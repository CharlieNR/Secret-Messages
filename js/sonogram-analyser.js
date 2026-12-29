/** Turns microphone audio into columns of a scrolling picture of high-pitched sound. */

import { FFT } from './modem/dsp.js';

/** Frequency range shown on screen; wide enough for all three bands. */
export const SCOPE_MIN_HZ = 16000;
export const SCOPE_MAX_HZ = 22500;
export const COLUMN_SECONDS = 0.01;
export const COLUMN_ROWS = 104;

const WINDOW_SECONDS = 0.0107; // Short enough to show each chirp as a slanted line.
const QUIETEST_DB = -140;
const HEADROOM_DB = 6; // Ignore ordinary fluctuations just above the noise floor.
const RANGE_DB = 30;

export class SonogramAnalyser {
  #pending = new Float32Array(0);
  #floor = null;

  constructor(sampleRate) {
    this.windowLength = 2 ** Math.round(Math.log2(sampleRate * WINDOW_SECONDS));
    this.hop = Math.round(sampleRate * COLUMN_SECONDS);
    this.fft = new FFT(this.windowLength * 2);
    this.window = Float32Array.from(
      { length: this.windowLength },
      (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / this.windowLength),
    );
    const hzPerBin = sampleRate / this.fft.size;
    this.rowBins = Array.from({ length: COLUMN_ROWS }, (_, row) => {
      const hz = SCOPE_MIN_HZ + ((row + 0.5) / COLUMN_ROWS) * (SCOPE_MAX_HZ - SCOPE_MIN_HZ);
      const bin = Math.round(hz / hzPerBin);
      return bin < this.fft.size / 2 ? bin : -1;
    });
  }

  /** @returns {Uint8Array[]} Finished columns: brightness 0-255, lowest pitch first. */
  push(samples) {
    const input = new Float32Array(this.#pending.length + samples.length);
    input.set(this.#pending);
    input.set(samples, this.#pending.length);

    const columns = [];
    let start = 0;
    for (; start + this.windowLength <= input.length; start += this.hop) {
      columns.push(this.#column(input.subarray(start, start + this.windowLength)));
    }
    this.#pending = input.slice(start);
    return columns;
  }

  #column(samples) {
    const re = new Float64Array(this.fft.size);
    const im = new Float64Array(this.fft.size);
    for (let i = 0; i < samples.length; i++) re[i] = samples[i] * this.window[i];
    this.fft.forward(re, im);

    const levels = this.rowBins.map((bin) =>
      bin < 0 ? QUIETEST_DB : 10 * Math.log10(re[bin] ** 2 + im[bin] ** 2 + 1e-14),
    );
    const median = levels.toSorted((a, b) => a - b)[levels.length >> 1];
    this.#floor ??= median;
    // Microphones often begin with pure silence, so catch up quickly from far off.
    const rate = Math.abs(median - this.#floor) > 10 ? 0.5 : 0.05;
    this.#floor += rate * (median - this.#floor);
    return Uint8Array.from(levels, (level) => {
      const brightness = (level - this.#floor - HEADROOM_DB) / RANGE_DB;
      return Math.round(255 * Math.min(1, Math.max(0, brightness)));
    });
  }
}
