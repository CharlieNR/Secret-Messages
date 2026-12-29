/** Small DSP toolkit: FFT, Kaiser-window filter design and fast FIR filtering. */

/** In-place radix-2 complex FFT of a fixed power-of-two size. */
export class FFT {
  constructor(size) {
    if (size < 2 || (size & (size - 1)) !== 0) {
      throw new RangeError(`FFT size must be a power of two, got ${size}`);
    }
    this.size = size;
    this.cos = new Float64Array(size / 2);
    this.sin = new Float64Array(size / 2);
    for (let i = 0; i < size / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / size);
      this.sin[i] = Math.sin((2 * Math.PI * i) / size);
    }
    this.reversed = new Uint32Array(size);
    const bits = Math.log2(size);
    for (let i = 0; i < size; i++) {
      this.reversed[i] = (this.reversed[i >> 1] >> 1) | ((i & 1) << (bits - 1));
    }
  }

  forward(re, im) {
    this.#transform(re, im, -1);
  }

  /** Inverse transform, including the 1/N scaling. */
  inverse(re, im) {
    this.#transform(re, im, 1);
    const scale = 1 / this.size;
    for (let i = 0; i < this.size; i++) {
      re[i] *= scale;
      im[i] *= scale;
    }
  }

  #transform(re, im, sign) {
    const { size, cos, sin, reversed } = this;
    for (let i = 0; i < size; i++) {
      const j = reversed[i];
      if (j > i) {
        let swap = re[i]; re[i] = re[j]; re[j] = swap;
        swap = im[i]; im[i] = im[j]; im[j] = swap;
      }
    }
    for (let half = 1; half < size; half *= 2) {
      const stride = size / (half * 2);
      for (let start = 0; start < size; start += half * 2) {
        for (let k = 0; k < half; k++) {
          const wr = cos[k * stride];
          const wi = sign * sin[k * stride];
          const a = start + k;
          const b = a + half;
          const tr = re[b] * wr - im[b] * wi;
          const ti = re[b] * wi + im[b] * wr;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
  }
}

/** Zeroth-order modified Bessel function, used by the Kaiser window. */
function besselI0(x) {
  let sum = 1;
  let term = 1;
  for (let k = 1; term > sum * 1e-12; k++) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
  }
  return sum;
}

/**
 * Design a continuous-time low-pass prototype (Kaiser-windowed sinc).
 *
 * Returning a function rather than a tap array lets the receiver evaluate it
 * at fractional sample positions, which is how it resamples 44.1 kHz input.
 *
 * @param {object} spec
 * @param {number} spec.sampleRate
 * @param {number} spec.passband  Upper edge of the passband in Hz.
 * @param {number} spec.stopband  Lower edge of the stopband in Hz.
 * @param {number} spec.attenuation  Stopband attenuation in dB (50 or more).
 * @returns {{halfWidth: number, at: (offset: number) => number}}
 */
export function designLowpass({ sampleRate, passband, stopband, attenuation }) {
  const transition = (2 * Math.PI * (stopband - passband)) / sampleRate;
  const halfWidth = Math.ceil((attenuation - 8) / (2.285 * transition) / 2);
  const beta = 0.1102 * (attenuation - 8.7);
  const cutoff = (passband + stopband) / sampleRate; // Full two-sided width, in cycles/sample.
  const windowScale = 1 / besselI0(beta);

  const at = (offset) => {
    const position = offset / halfWidth;
    if (Math.abs(position) >= 1) return 0;
    const window = besselI0(beta * Math.sqrt(1 - position * position)) * windowScale;
    const x = Math.PI * cutoff * offset;
    const sinc = Math.abs(x) < 1e-9 ? 1 : Math.sin(x) / x;
    return cutoff * sinc * window;
  };
  return { halfWidth, at };
}

/**
 * Filter a real signal with real FIR taps by FFT overlap-add.
 * The output has the input's length and is aligned with it (group delay
 * removed), assuming symmetric, odd-length taps.
 */
export function filterAligned(signal, taps) {
  const size = 2 ** Math.ceil(Math.log2(Math.max(4096, taps.length * 8)));
  const blockLength = size - taps.length + 1;
  const delay = (taps.length - 1) / 2;
  const fft = new FFT(size);

  const tapsRe = new Float64Array(size);
  const tapsIm = new Float64Array(size);
  tapsRe.set(taps);
  fft.forward(tapsRe, tapsIm);

  const output = new Float32Array(signal.length);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  const overlapAdd = (block, start) => {
    const from = Math.max(0, delay - start);
    const to = Math.min(size, signal.length + delay - start);
    for (let i = from; i < to; i++) output[start + i - delay] += block[i];
  };

  // The taps are real, so two real blocks can share one complex transform:
  // one travels in the real part, the next in the imaginary part.
  for (let start = 0; start < signal.length; start += blockLength * 2) {
    const middle = start + blockLength;
    re.fill(0);
    im.fill(0);
    re.set(signal.subarray(start, Math.min(middle, signal.length)));
    if (middle < signal.length) {
      im.set(signal.subarray(middle, Math.min(middle + blockLength, signal.length)));
    }
    fft.forward(re, im);
    for (let i = 0; i < size; i++) {
      const productRe = re[i] * tapsRe[i] - im[i] * tapsIm[i];
      im[i] = re[i] * tapsIm[i] + im[i] * tapsRe[i];
      re[i] = productRe;
    }
    fft.inverse(re, im);
    overlapAdd(re, start);
    if (middle < signal.length) overlapAdd(im, middle);
  }
  return output;
}
