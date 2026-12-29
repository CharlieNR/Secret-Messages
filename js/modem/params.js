/**
 * Physical-layer constants shared by the modulator and demodulator.
 * Changing any of these breaks compatibility with phones running an older copy.
 */

/** Bits carried by one chirp. Matches the Reed-Solomon field, GF(2^6). */
export const SYMBOL_BITS = 6;
export const SYMBOL_COUNT = 1 << SYMBOL_BITS;

/** Width of the frequency sweep in Hz. */
export const BANDWIDTH = 1500;

/** Duration of one data chirp in seconds (about 42.7 ms). */
export const SYMBOL_SECONDS = SYMBOL_COUNT / BANDWIDTH;

/** Each half of the preamble (one up-sweep, one down-sweep), in symbol durations. */
export const PREAMBLE_SYMBOLS = 4;

/** Complex baseband rate used by the receiver: four samples per chip. */
export const BASEBAND_RATE = BANDWIDTH * 4;
export const SAMPLES_PER_SYMBOL = SYMBOL_COUNT * 4;
export const PREAMBLE_SAMPLES = PREAMBLE_SYMBOLS * SAMPLES_PER_SYMBOL;

/**
 * Sweep ranges, separated by 500 Hz so neighbouring bands cannot be confused.
 * "standard" matches the 18.5-20 kHz range Android uses for its near-ultrasound
 * hardware tests, so it is the highest range phones are commonly built to handle.
 */
export const BANDS = Object.freeze({
  low: Object.freeze({ id: 'low', centre: 17250, minSampleRate: 44100 }),
  standard: Object.freeze({ id: 'standard', centre: 19250, minSampleRate: 44100 }),
  high: Object.freeze({ id: 'high', centre: 21250, minSampleRate: 48000 }),
});

export const DEFAULT_BAND = 'standard';

/** Whether audio at `sampleRate` can represent every frequency in `band`. */
export function bandSupportsRate(band, sampleRate) {
  return Math.round(sampleRate) >= band.minSampleRate;
}
