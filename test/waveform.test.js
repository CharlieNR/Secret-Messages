import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FFT } from '../js/modem/dsp.js';
import { chirpSequence, modulate, sequenceSeconds } from '../js/modem/modulator.js';
import { BANDS, BANDWIDTH } from '../js/modem/params.js';

/** Average power spectrum with a Blackman-Harris window (sidelobes below -92 dB). */
function powerSpectrum(signal, size = 4096) {
  const fft = new FFT(size);
  const power = new Float64Array(size / 2);
  for (let start = 0; start + size <= signal.length; start += size / 2) {
    const re = new Float64Array(size);
    const im = new Float64Array(size);
    for (let i = 0; i < size; i++) {
      const a = (2 * Math.PI * i) / size;
      const window =
        0.35875 - 0.48829 * Math.cos(a) + 0.14128 * Math.cos(2 * a) - 0.01168 * Math.cos(3 * a);
      re[i] = signal[start + i] * window;
    }
    fft.forward(re, im);
    for (let bin = 0; bin < size / 2; bin++) power[bin] += re[bin] ** 2 + im[bin] ** 2;
  }
  return power;
}

function powerBetween(spectrum, sampleRate, from, to) {
  const hzPerBin = sampleRate / 2 / spectrum.length;
  return spectrum
    .subarray(Math.ceil(from / hzPerBin), Math.floor(to / hzPerBin))
    .reduce((sum, value) => sum + value, 0);
}

for (const [band, sampleRate] of [
  [BANDS.low, 48000],
  [BANDS.standard, 48000],
  [BANDS.standard, 44100],
  [BANDS.high, 48000],
]) {
  test(`${band.id} band at ${sampleRate} Hz stays out of the audible range`, () => {
    const spectrum = powerSpectrum(modulate('Can you hear this? No.', { band, sampleRate }));
    const total = powerBetween(spectrum, sampleRate, 0, sampleRate / 2);
    const sweepBottom = band.centre - BANDWIDTH / 2;
    const leakage = 10 * Math.log10(powerBetween(spectrum, sampleRate, 0, sweepBottom - 750) / total);
    assert.ok(leakage < -80, `leakage is ${leakage.toFixed(1)} dB`);
  });
}

test('waveform has the advertised length, no clipping and silent ends', () => {
  const text = 'Hello';
  const samples = modulate(text, { band: BANDS.standard, sampleRate: 48000 });
  assert.equal(samples.length, Math.ceil(sequenceSeconds(chirpSequence(text)) * 48000));
  assert.ok(samples.every((sample) => Math.abs(sample) <= 0.9001));
  assert.ok(Math.abs(samples[0]) < 0.001);
  assert.ok(Math.abs(samples.at(-1)) < 0.001);
});
