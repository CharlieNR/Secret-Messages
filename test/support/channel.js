/** Simulated acoustic path between two phones. */

import { createGaussian, createRandom } from './random.js';

const HALF_WIDTH = 32;
const PHASES = 256;

/** Hann-windowed sinc kernels for each of 256 fractional positions. */
const KERNELS = Array.from({ length: PHASES + 1 }, (_, phase) =>
  Float32Array.from({ length: HALF_WIDTH * 2 }, (_, tap) => {
    const x = phase / PHASES - (tap - HALF_WIDTH + 1);
    const sinc = Math.abs(x) < 1e-9 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    return sinc * (0.5 + 0.5 * Math.cos((Math.PI * x) / HALF_WIDTH));
  }),
);

/** Resample `signal`, reading `step` input samples per output sample. */
function resample(signal, step) {
  if (step === 1) return signal;
  const output = new Float32Array(Math.ceil(signal.length / step));
  for (let i = 0; i < output.length; i++) {
    const position = i * step;
    const whole = Math.floor(position);
    const kernel = KERNELS[Math.round((position - whole) * PHASES)];
    const start = whole - HALF_WIDTH + 1;
    let sum = 0;
    for (let tap = 0; tap < kernel.length; tap++) sum += (signal[start + tap] ?? 0) * kernel[tap];
    output[i] = sum;
  }
  return output;
}

/**
 * @param {Float32Array} signal
 * @param {object} options
 * @param {number} options.sampleRate      Transmitter rate.
 * @param {number} [options.receiverRate]  Microphone rate.
 * @param {number} [options.timeScalePpm]  Clock mismatch and movement combined.
 * @param {{delayMs: number, gain: number}[]} [options.echoes]
 * @param {number} [options.snrDb]         Within the 1.5 kHz signal band.
 * @param {number} [options.speechLevel]   RMS of loud audible-band interference.
 * @param {number} [options.level]         Signal scaling, for distance.
 * @param {number} [options.leadSeconds]   Silence before the message.
 * @param {number} [options.seed]
 */
export function transmit(signal, options) {
  const {
    sampleRate,
    receiverRate = sampleRate,
    timeScalePpm = 0,
    echoes = [],
    snrDb = Infinity,
    speechLevel = 0,
    level = 0.05,
    leadSeconds = 0.3,
    seed = 1,
  } = options;
  const random = createRandom(seed);
  const gaussian = createGaussian(random);
  const lead = Math.round((leadSeconds + random() * 0.05) * receiverRate);
  const tail = Math.round(0.8 * receiverRate);
  const received = resample(signal, (sampleRate / receiverRate) * (1 + timeScalePpm / 1e6));
  const output = new Float32Array(lead + received.length + tail);

  for (const { delayMs, gain } of [{ delayMs: 0, gain: 1 }, ...echoes]) {
    const delay = lead + Math.round((delayMs / 1000) * receiverRate);
    const end = Math.min(received.length, output.length - delay);
    for (let i = 0; i < end; i++) output[delay + i] += level * gain * received[i];
  }

  // White noise whose power inside the 1.5 kHz band gives the requested SNR.
  const signalPower = (level * 0.9) ** 2 / 2;
  const noiseRms = Math.sqrt((signalPower / 10 ** (snrDb / 10)) * (receiverRate / 2 / 1500));
  // Four cascaded low-pass poles leave energy only at speech frequencies.
  const poles = new Float64Array(4);
  for (let i = 0; i < output.length; i++) {
    output[i] += noiseRms * gaussian();
    if (speechLevel === 0) continue;
    let sample = gaussian() * speechLevel * 7;
    for (let pole = 0; pole < poles.length; pole++) {
      poles[pole] += 0.1 * (sample - poles[pole]);
      sample = poles[pole];
    }
    output[i] += sample;
  }
  return output;
}

/** Push audio through a demodulator in microphone-sized chunks. */
export function feed(demodulator, audio, chunkSize = 2048) {
  for (let i = 0; i < audio.length; i += chunkSize) {
    demodulator.push(audio.subarray(i, i + chunkSize));
  }
}
