/**
 * Message framing: turns text into six-bit symbols and back.
 *
 * On-air order after the preamble:
 *   header   6 data + 8 parity symbols
 *   payload  UTF-8 bytes split into blocks of up to 39 symbols plus parity,
 *            interleaved so that a burst of noise is shared between blocks
 *
 * Header bits: version (2) | flags (2) | byte length (8) | payload CRC-16 | header CRC-8
 */

import { SYMBOL_BITS, SYMBOL_COUNT } from './params.js';
import { decodeBlock, encodeBlock } from './reed-solomon.js';

const PROTOCOL_VERSION = 1;
const HEADER_DATA_SYMBOLS = 6;
const HEADER_PARITY_SYMBOLS = 8;
const MAX_BLOCK_DATA_SYMBOLS = 39;

export const HEADER_SYMBOLS = HEADER_DATA_SYMBOLS + HEADER_PARITY_SYMBOLS;

/** About 20 seconds of sound. */
export const MAX_MESSAGE_BYTES = 200;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

export const byteLength = (text) => textEncoder.encode(text).length;

function crc8(bytes) {
  let crc = 0xff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = crc & 0x80 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
  }
  return crc;
}

function crc16(bytes) {
  let crc = 0xffff;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

/** Regroup a stream of `fromBits`-wide values, padding the tail with zeros. */
function regroupBits(values, fromBits, toBits, outputLength) {
  const output = new Uint8Array(outputLength);
  let buffer = 0;
  let bitCount = 0;
  let written = 0;
  for (const value of values) {
    buffer = (buffer << fromBits) | value;
    bitCount += fromBits;
    while (bitCount >= toBits && written < outputLength) {
      bitCount -= toBits;
      output[written++] = (buffer >> bitCount) & ((1 << toBits) - 1);
    }
    buffer &= (1 << bitCount) - 1;
  }
  if (bitCount > 0 && written < outputLength) output[written] = buffer << (toBits - bitCount);
  return output;
}

const bytesToSymbols = (bytes) =>
  regroupBits(bytes, 8, SYMBOL_BITS, Math.ceil((bytes.length * 8) / SYMBOL_BITS));
const symbolsToBytes = (symbols, length) => regroupBits(symbols, SYMBOL_BITS, 8, length);

/** Roughly one parity symbol for every two of data, with a floor for short blocks. */
const parityFor = (dataSymbols) => 2 * Math.ceil(dataSymbols / 4) + 4;

/** Work out block sizes from the message length alone, so both ends agree. */
function payloadLayout(messageBytes) {
  const dataSymbols = Math.ceil((messageBytes * 8) / SYMBOL_BITS);
  const blockCount = Math.ceil(dataSymbols / MAX_BLOCK_DATA_SYMBOLS);
  const blocks = Array.from({ length: blockCount }, (_, i) => {
    const data = Math.floor(dataSymbols / blockCount) + (i < dataSymbols % blockCount ? 1 : 0);
    return { data, parity: parityFor(data), total: data + parityFor(data) };
  });

  const order = []; // Transmission order as [block, index within block] pairs.
  const longest = Math.max(...blocks.map((block) => block.total));
  for (let index = 0; index < longest; index++) {
    blocks.forEach((block, i) => {
      if (index < block.total) order.push([i, index]);
    });
  }
  return { blocks, order };
}

export const payloadSymbolCount = (messageBytes) => payloadLayout(messageBytes).order.length;

/** Encode text into the full symbol sequence that follows the preamble. */
export function encodeFrame(text) {
  const payload = textEncoder.encode(text);
  if (payload.length === 0) throw new RangeError('Message is empty');
  if (payload.length > MAX_MESSAGE_BYTES) {
    throw new RangeError(`Message is ${payload.length} bytes; the limit is ${MAX_MESSAGE_BYTES}`);
  }

  const checksum = crc16(payload);
  // Version and flags share the first byte's low nibble; it is sent as four bits.
  const headerBytes = [PROTOCOL_VERSION << 2, payload.length, checksum >> 8, checksum & 0xff];
  const [prefix, ...rest] = [...headerBytes, crc8(headerBytes)];
  const nibbles = [prefix, ...rest.flatMap((byte) => [byte >> 4, byte & 0xf])];
  const header = encodeBlock(
    regroupBits(nibbles, 4, SYMBOL_BITS, HEADER_DATA_SYMBOLS),
    HEADER_PARITY_SYMBOLS,
  );

  const { blocks, order } = payloadLayout(payload.length);
  const dataSymbols = bytesToSymbols(payload);
  let offset = 0;
  const encodedBlocks = blocks.map(({ data, parity }) => {
    const block = encodeBlock(dataSymbols.subarray(offset, offset + data), parity);
    offset += data;
    return block;
  });

  return Uint8Array.from([...header, ...order.map(([block, index]) => encodedBlocks[block][index])]);
}

/**
 * Decode one block from per-chirp evidence.
 *
 * Each entry of `evidence` holds a likelihood score for all 64 symbol values.
 * The block is decoded repeatedly, each time discarding more of the least
 * certain chirps, and the codeword that best explains the audio wins.
 */
function decodeSoftBlock(evidence, parity, maxErasures) {
  const received = new Uint8Array(evidence.length);
  const confidence = new Float64Array(evidence.length);
  evidence.forEach((scores, i) => {
    let best = 0;
    let runnerUp = -Infinity;
    for (let value = 1; value < SYMBOL_COUNT; value++) {
      if (scores[value] > scores[best]) {
        runnerUp = scores[best];
        best = value;
      } else if (scores[value] > runnerUp) {
        runnerUp = scores[value];
      }
    }
    received[i] = best;
    confidence[i] = scores[best] - runnerUp;
  });

  const leastCertainFirst = [...received.keys()].sort((a, b) => confidence[a] - confidence[b]);
  let bestBlock = null;
  let bestScore = -Infinity;
  for (let erasures = 0; erasures <= maxErasures; erasures += 2) {
    const block = decodeBlock(received, parity, leastCertainFirst.slice(0, erasures));
    if (!block) continue;
    const score = evidence.reduce((sum, scores, i) => sum + scores[block[i]], 0);
    if (score > bestScore) {
      bestScore = score;
      bestBlock = block;
    }
  }
  return bestBlock && { block: bestBlock, score: bestScore };
}

/**
 * @param {Float32Array[]} evidence  Scores for the header chirps.
 * @returns {{messageBytes: number, checksum: number, score: number}|null}
 */
export function decodeHeader(evidence) {
  // Hold some parity back for error detection: an 8-bit checksum is weak alone.
  const decoded = decodeSoftBlock(evidence, HEADER_PARITY_SYMBOLS, HEADER_PARITY_SYMBOLS / 2);
  if (!decoded) return null;

  const nibbles = regroupBits(decoded.block.subarray(0, HEADER_DATA_SYMBOLS), SYMBOL_BITS, 4, 9);
  const byteAt = (i) => (nibbles[i] << 4) | nibbles[i + 1];
  const [prefix, messageBytes, high, low, check] = [nibbles[0], byteAt(1), byteAt(3), byteAt(5), byteAt(7)];
  if (check !== crc8([prefix, messageBytes, high, low])) return null;
  // Reserved flags must be zero, so later versions can use them safely.
  if (prefix !== PROTOCOL_VERSION << 2) return null;
  if (messageBytes === 0 || messageBytes > MAX_MESSAGE_BYTES) return null;
  return { messageBytes, checksum: (high << 8) | low, score: decoded.score };
}

/**
 * @param {Float32Array[]} evidence  Scores for the payload chirps, in on-air order.
 * @param {{messageBytes: number, checksum: number}} header
 * @returns {string|null}
 */
export function decodePayload(evidence, header) {
  const { blocks, order } = payloadLayout(header.messageBytes);
  const blockEvidence = blocks.map(() => []);
  order.forEach(([block], i) => blockEvidence[block].push(evidence[i]));

  const dataSymbols = [];
  for (const [i, { data, parity }] of blocks.entries()) {
    const decoded = decodeSoftBlock(blockEvidence[i], parity, parity);
    if (!decoded) return null;
    dataSymbols.push(...decoded.block.subarray(0, data));
  }

  const payload = symbolsToBytes(dataSymbols, header.messageBytes);
  if (crc16(payload) !== header.checksum) return null;
  try {
    return textDecoder.decode(payload);
  } catch {
    return null;
  }
}
