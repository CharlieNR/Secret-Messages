/** Transmitter: renders text as a ready-to-play audio waveform. */

import { chirpPhase, dataChirp, preambleDown, preambleUp } from './chirps.js';
import { designLowpass, filterAligned } from './dsp.js';
import { encodeFrame } from './frame.js';
import { BANDWIDTH, SYMBOL_SECONDS } from './params.js';

const PEAK_LEVEL = 0.9;
const FADE_SECONDS = SYMBOL_SECONDS * 0.75;

/** Every chirp in the transmission, including fade-in and fade-out padding. */
export function chirpSequence(text) {
  return [
    dataChirp(0), // Gives the speaker amplifier time to wake and settle.
    preambleUp(),
    preambleDown(),
    ...Array.from(encodeFrame(text), dataChirp),
    dataChirp(0), // Keeps the fade-out clear of the last real chirp.
  ];
}

export const sequenceSeconds = (chirps) =>
  chirps.reduce((total, chirp) => total + chirp.seconds, 0);

/**
 * Band-pass filter centred on the carrier. Chirps jump between frequencies, and
 * without this each jump would leak a faint but audible click.
 */
function bandpassTaps(centre, sampleRate) {
  const { halfWidth, at } = designLowpass({
    sampleRate,
    passband: BANDWIDTH / 2 + 50,
    stopband: BANDWIDTH / 2 + 750,
    attenuation: 90,
  });
  return Float64Array.from({ length: halfWidth * 2 + 1 }, (_, i) => {
    const offset = i - halfWidth;
    return 2 * at(offset) * Math.cos((2 * Math.PI * centre * offset) / sampleRate);
  });
}

/**
 * @param {string} text
 * @param {{band: {centre: number}, sampleRate: number}} options
 * @returns {Float32Array} Mono samples.
 */
export function modulate(text, { band, sampleRate }) {
  const chirps = chirpSequence(text);
  const duration = sequenceSeconds(chirps);
  const samples = new Float32Array(Math.ceil(duration * sampleRate));

  let chirpStart = 0;
  let phaseAtStart = 0;
  let index = 0;
  for (const chirp of chirps) {
    const chirpEnd = chirpStart + chirp.seconds;
    for (; index < samples.length && index / sampleRate < chirpEnd; index++) {
      const time = index / sampleRate;
      const cycles = band.centre * time + phaseAtStart + chirpPhase(chirp, time - chirpStart);
      const fade = Math.min(1, time / FADE_SECONDS, (duration - time) / FADE_SECONDS);
      samples[index] = Math.sin(2 * Math.PI * (cycles % 1)) * Math.sin((Math.PI / 2) * fade) ** 2;
    }
    // Carrying the phase forward keeps the envelope constant between chirps.
    phaseAtStart += chirpPhase(chirp, chirp.seconds);
    chirpStart = chirpEnd;
  }

  const filtered = filterAligned(samples, bandpassTaps(band.centre, sampleRate));
  const peak = filtered.reduce((max, sample) => Math.max(max, Math.abs(sample)), 0);
  return filtered.map((sample) => (sample * PEAK_LEVEL) / peak);
}
