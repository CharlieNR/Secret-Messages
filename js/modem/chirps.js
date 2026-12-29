/** Mathematical description of the chirps, shared by both ends of the link. */

import {
  BANDWIDTH,
  BASEBAND_RATE,
  PREAMBLE_SYMBOLS,
  SYMBOL_COUNT,
  SYMBOL_SECONDS,
} from './params.js';

/**
 * A data chirp sweeps upwards across the band once. Its value sets the starting
 * frequency, and it wraps from the top of the band to the bottom part-way.
 */
export const dataChirp = (value) => ({ kind: 'data', value, seconds: SYMBOL_SECONDS });

/** Slow full-band sweeps used to detect a message and measure its timing. */
export const preambleUp = () => ({ kind: 'up', seconds: SYMBOL_SECONDS * PREAMBLE_SYMBOLS });
export const preambleDown = () => ({ kind: 'down', seconds: SYMBOL_SECONDS * PREAMBLE_SYMBOLS });

/** Phase in cycles, relative to the band centre, `time` seconds into the chirp. */
export function chirpPhase(chirp, time) {
  const sweep = (BANDWIDTH * time * time) / (2 * chirp.seconds);
  const edge = (BANDWIDTH / 2) * time;
  if (chirp.kind === 'up') return sweep - edge;
  if (chirp.kind === 'down') return edge - sweep;

  const shift = chirp.value / SYMBOL_COUNT;
  const wrapTime = (1 - shift) * chirp.seconds;
  const wrapped = time > wrapTime ? BANDWIDTH * (time - wrapTime) : 0;
  return sweep - edge + BANDWIDTH * shift * time - wrapped;
}

/** Sample a chirp at the receiver's complex baseband rate. */
export function chirpTemplate(chirp) {
  const length = Math.round(chirp.seconds * BASEBAND_RATE);
  const re = new Float32Array(length);
  const im = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const angle = 2 * Math.PI * chirpPhase(chirp, i / BASEBAND_RATE);
    re[i] = Math.cos(angle);
    im[i] = Math.sin(angle);
  }
  return { re, im, length };
}
