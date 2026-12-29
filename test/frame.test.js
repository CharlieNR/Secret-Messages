import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  HEADER_SYMBOLS,
  MAX_MESSAGE_BYTES,
  byteLength,
  decodeHeader,
  decodePayload,
  encodeFrame,
  payloadSymbolCount,
} from '../js/modem/frame.js';
import { createRandom } from './support/random.js';

/** Perfect evidence: all the weight on the symbol that was sent. */
const certain = (symbols) =>
  Array.from(symbols, (symbol) => Float32Array.from({ length: 64 }, (_, v) => (v === symbol ? 1 : 0)));

function roundTrip(text) {
  const evidence = certain(encodeFrame(text));
  const header = decodeHeader(evidence.slice(0, HEADER_SYMBOLS));
  assert.equal(header.messageBytes, byteLength(text));
  assert.equal(evidence.length, HEADER_SYMBOLS + payloadSymbolCount(header.messageBytes));
  return decodePayload(evidence.slice(HEADER_SYMBOLS), header);
}

test('round-trips every message length', () => {
  for (let length = 1; length <= MAX_MESSAGE_BYTES; length++) {
    const text = Array.from({ length }, (_, i) => String.fromCharCode(33 + ((i * 7) % 90))).join('');
    assert.equal(roundTrip(text), text);
  }
});

test('round-trips accents, other scripts, emoji and newlines', () => {
  for (const text of ['Café à 8 h', '秘密のメッセージ', '👩‍👩‍👧 🦇🔊', 'line one\nline two', '\u0000']) {
    assert.equal(roundTrip(text), text);
  }
});

test('rejects empty and over-long messages', () => {
  assert.throws(() => encodeFrame(''), RangeError);
  assert.throws(() => encodeFrame('x'.repeat(MAX_MESSAGE_BYTES + 1)), RangeError);
  assert.throws(() => encodeFrame('🦇'.repeat(MAX_MESSAGE_BYTES / 4 + 1)), RangeError);
});

test('almost never accepts a header made of noise', () => {
  const random = createRandom(5);
  let accepted = 0;
  for (let trial = 0; trial < 20000; trial++) {
    const evidence = Array.from({ length: HEADER_SYMBOLS }, () => Float32Array.from({ length: 64 }, random));
    if (decodeHeader(evidence)) accepted++;
  }
  assert.ok(accepted <= 2, `${accepted} of 20000 noise headers accepted`);
});

test('reports a damaged payload instead of returning wrong text', () => {
  const evidence = certain(encodeFrame('The password is swordfish'));
  const header = decodeHeader(evidence.slice(0, HEADER_SYMBOLS));
  const payload = evidence.slice(HEADER_SYMBOLS);
  const random = createRandom(9);
  for (let trial = 0; trial < 200; trial++) {
    const damaged = payload.map((scores) =>
      random() < 0.6 ? Float32Array.from({ length: 64 }, random) : scores,
    );
    const text = decodePayload(damaged, header);
    assert.ok(text === null || text === 'The password is swordfish');
  }
});
