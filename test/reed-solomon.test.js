import assert from 'node:assert/strict';
import { test } from 'node:test';

import { decodeBlock, encodeBlock } from '../js/modem/reed-solomon.js';
import { createRandom } from './support/random.js';

const random = createRandom(1);
const randomInt = (limit) => Math.floor(random() * limit);

function randomIndices(count, length) {
  const indices = new Set();
  while (indices.size < count) indices.add(randomInt(length));
  return [...indices];
}

test('repairs every mix of errors and erasures within capacity', () => {
  for (let trial = 0; trial < 3000; trial++) {
    const parity = 2 * (1 + randomInt(12));
    const dataLength = 1 + randomInt(63 - parity);
    const data = Uint8Array.from({ length: dataLength }, () => randomInt(64));
    const block = encodeBlock(data, parity);

    const erasureCount = randomInt(Math.min(parity, block.length) + 1);
    const errorLimit = Math.min((parity - erasureCount) >> 1, block.length - erasureCount);
    const errorCount = randomInt(errorLimit + 1);
    const damaged = randomIndices(erasureCount + errorCount, block.length);

    const received = block.slice();
    damaged.forEach((index, i) => {
      // Erasures may happen to hold the right value; errors never do.
      received[index] ^= i < erasureCount ? randomInt(64) : 1 + randomInt(63);
    });
    assert.deepEqual(decodeBlock(received, parity, damaged.slice(0, erasureCount)), block);
  }
});

test('never returns an invalid codeword when damage exceeds capacity', () => {
  let rejected = 0;
  for (let trial = 0; trial < 500; trial++) {
    const data = Uint8Array.from({ length: 30 }, () => randomInt(64));
    const received = encodeBlock(data, 12);
    for (const index of randomIndices(12, received.length)) received[index] ^= 1 + randomInt(63);
    const decoded = decodeBlock(received, 12);
    if (decoded === null) rejected++;
    else assert.deepEqual(decodeBlock(decoded, 12), decoded);
  }
  assert.ok(rejected > 450, `only ${rejected} of 500 rejected`);
});

test('refuses blocks longer than the field allows', () => {
  assert.throws(() => encodeBlock(new Uint8Array(50), 20), RangeError);
});
