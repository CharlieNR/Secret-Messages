/** End-to-end decoding through simulated noise, echoes, movement and clock error. */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { exchange, messagesIn } from './support/receive.js';
import { createRandom } from './support/random.js';

const TEXT = 'Meet me by the old oak tree at half past eight 🗺️';
const SEEDS = [1, 2, 3, 4];
/** Reflections vary far more from one arrangement to the next, so try more of them. */
const ROOM_SEEDS = Array.from({ length: 12 }, (_, i) => i + 1);

/** A reverberant room: many random reflections fading over `decayMs`. */
function roomEchoes(seed, { count, decayMs, strength }) {
  const random = createRandom(seed * 31);
  return Array.from({ length: count }, () => {
    const delayMs = random() * decayMs * 1.5;
    const polarity = random() < 0.5 ? -1 : 1;
    return { delayMs, gain: polarity * strength * Math.exp((-3 * delayMs) / decayMs) * (0.3 + random()) };
  });
}

const CONDITIONS = {
  'a quiet room': {},
  'noise 5 dB louder than the signal': { snrDb: -5 },
  'a 44.1 kHz microphone': { receiverRate: 44100, snrDb: -3 },
  'speech 40 dB louder than the signal': { speechLevel: 0.3, level: 0.004, snrDb: 0 },
  'a phone moving closer at 1 m/s': { timeScalePpm: 2900, snrDb: -3 },
  'a phone moving away at 1 m/s': { timeScalePpm: -2900, snrDb: -3 },
  'an echo as strong as the direct sound': { echoes: [{ delayMs: 0.5, gain: 0.95 }], snrDb: 0 },
  'a reverberant room': (seed) => ({
    echoes: roomEchoes(seed, { count: 20, decayMs: 25, strength: 0.8 }),
    snrDb: 3,
  }),
  // Early echoes stronger than the direct sound once dragged the timing off.
  'strong reflections from a table top': (seed) => ({
    echoes: roomEchoes(seed, { count: 12, decayMs: 10, strength: 0.8 }),
    snrDb: 3,
  }),
};

for (const [name, condition] of Object.entries(CONDITIONS)) {
  test(`decodes in ${name}`, () => {
    for (const seed of typeof condition === 'function' ? ROOM_SEEDS : SEEDS) {
      const channel = typeof condition === 'function' ? condition(seed) : condition;
      assert.deepEqual(messagesIn(exchange(TEXT, { ...channel, seed })), [TEXT], `seed ${seed}`);
    }
  });
}
