import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MAX_MESSAGE_BYTES } from '../js/modem/frame.js';
import { modulate } from '../js/modem/modulator.js';
import { BANDS } from '../js/modem/params.js';
import { transmit } from './support/channel.js';
import { createGaussian, createRandom } from './support/random.js';
import { exchange, listen, messagesIn } from './support/receive.js';

const sampleRate = 48000;

test('decodes the longest message in every band despite mismatched clocks', () => {
  const text = 'abcdefghi '.repeat(MAX_MESSAGE_BYTES / 10);
  for (const band of Object.values(BANDS)) {
    assert.deepEqual(messagesIn(exchange(text, { band, timeScalePpm: 100, snrDb: 0 })), [text], band.id);
  }
});

test('reports incoming, rising progress, then the message', () => {
  const events = exchange('A reasonably long message to show progress with', { snrDb: 10 });
  assert.equal(events[0].type, 'incoming');
  assert.equal(events.at(-1).type, 'message');
  const fractions = events.filter((event) => event.type === 'progress').map((event) => event.fraction);
  assert.ok(fractions.length > 5);
  assert.deepEqual(fractions, fractions.toSorted((a, b) => a - b));
  assert.equal(new Set(events.map((event) => event.id)).size, 1);
});

test('decodes back-to-back messages', () => {
  const first = modulate('First', { band: BANDS.standard, sampleRate });
  const second = modulate('Second', { band: BANDS.standard, sampleRate });
  const joined = new Float32Array(first.length + second.length);
  joined.set(first);
  joined.set(second, first.length);
  assert.deepEqual(messagesIn(listen(transmit(joined, { sampleRate, snrDb: 5 }))), ['First', 'Second']);
});

test('reports a message that is cut off part-way', () => {
  const waveform = modulate('This one never finishes, sadly', { band: BANDS.standard, sampleRate });
  const audio = new Float32Array(waveform.length + sampleRate);
  audio.set(waveform.subarray(0, waveform.length * 0.4));
  const noise = createGaussian(createRandom(3));
  const events = listen(audio.map((sample) => sample * 0.05 + noise() * 0.001));
  assert.deepEqual(messagesIn(events), []);
  assert.equal(events.at(-1).type, 'failed');
});

test('ignores messages in other bands', () => {
  const waveform = modulate('Wrong band', { band: BANDS.low, sampleRate });
  const audio = transmit(waveform, { sampleRate, snrDb: 20 });
  assert.deepEqual(listen(audio, { band: BANDS.standard }), []);
  assert.deepEqual(listen(audio, { band: BANDS.high }), []);
});

test('stays silent through a minute of noise', () => {
  const noise = createGaussian(createRandom(11));
  const audio = Float32Array.from({ length: sampleRate * 60 }, () => noise() * 0.05);
  assert.deepEqual(listen(audio), []);
});

test('gives the same result whatever the audio chunk size', () => {
  const waveform = modulate('Chunky', { band: BANDS.standard, sampleRate });
  const audio = transmit(waveform, { sampleRate, snrDb: 0 });
  for (const chunkSize of [128, 1000, 48000]) {
    assert.deepEqual(messagesIn(listen(audio, { chunkSize })), ['Chunky'], `chunk ${chunkSize}`);
  }
});
