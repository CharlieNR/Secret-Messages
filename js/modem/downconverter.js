/** Shifts one band of real audio down to complex baseband at BASEBAND_RATE. */

import { designLowpass } from './dsp.js';
import { BANDWIDTH, BASEBAND_RATE } from './params.js';

const greatestCommonDivisor = (a, b) => (b === 0 ? a : greatestCommonDivisor(b, a % b));

/**
 * A polyphase resampler, so 44.1 kHz microphones work as well as 48 kHz ones.
 * The high stopband attenuation is what stops nearby speech, which can be far
 * louder than the ultrasound, from swamping the signal.
 */
export class Downconverter {
  #coefficients = [];
  #pending = new Float32Array(0);
  #pendingStart = 0; // Absolute index of pending[0] in the input stream.
  #outputIndex = 0;

  constructor({ sampleRate, centre }) {
    const { halfWidth, at } = designLowpass({
      sampleRate,
      passband: BANDWIDTH / 2 + 100,
      stopband: BANDWIDTH / 2 + 750,
      attenuation: 85,
    });
    const divisor = greatestCommonDivisor(sampleRate, BASEBAND_RATE);
    this.phases = BASEBAND_RATE / divisor;
    this.stride = sampleRate / divisor;
    this.halfWidth = halfWidth;
    this.centre = centre;

    for (let phase = 0; phase < this.phases; phase++) {
      const re = new Float32Array(halfWidth * 2);
      const im = new Float32Array(halfWidth * 2);
      for (let tap = 0; tap < halfWidth * 2; tap++) {
        const offset = phase / this.phases - (tap - halfWidth + 1);
        const angle = (2 * Math.PI * centre * offset) / sampleRate;
        re[tap] = 2 * at(offset) * Math.cos(angle);
        im[tap] = 2 * at(offset) * Math.sin(angle);
      }
      this.#coefficients.push({ re, im });
    }
  }

  /** Feed audio in; `emit(re, im)` is called once per baseband sample. */
  push(samples, emit) {
    const input = new Float32Array(this.#pending.length + samples.length);
    input.set(this.#pending);
    input.set(samples, this.#pending.length);
    const inputEnd = this.#pendingStart + input.length;
    const { halfWidth, phases, stride, centre } = this;

    let firstNeeded = this.#pendingStart;
    for (;;) {
      const position = this.#outputIndex * stride;
      const whole = Math.floor(position / phases);
      firstNeeded = Math.max(this.#pendingStart, whole - halfWidth + 1);
      if (whole + halfWidth >= inputEnd) break;

      const taps = this.#coefficients[position % phases];
      const start = whole - halfWidth + 1 - this.#pendingStart;
      let re = 0;
      let im = 0;
      for (let tap = Math.max(0, -start); tap < halfWidth * 2; tap++) {
        const sample = input[start + tap];
        re += sample * taps.re[tap];
        im += sample * taps.im[tap];
      }

      // Integer arithmetic keeps the oscillator exact however long we listen.
      const cycles = ((centre * (this.#outputIndex % BASEBAND_RATE)) % BASEBAND_RATE) / BASEBAND_RATE;
      const cos = Math.cos(2 * Math.PI * cycles);
      const sin = Math.sin(2 * Math.PI * cycles);
      emit(re * cos + im * sin, im * cos - re * sin);
      this.#outputIndex++;
    }

    this.#pending = input.slice(firstNeeded - this.#pendingStart);
    this.#pendingStart = firstNeeded;
  }
}
