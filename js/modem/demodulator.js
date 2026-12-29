/** Receiver: watches one band of microphone audio and reports decoded messages. */

import { chirpTemplate, dataChirp, preambleDown, preambleUp } from './chirps.js';
import { Downconverter } from './downconverter.js';
import { FFT } from './dsp.js';
import { HEADER_SYMBOLS, decodeHeader, decodePayload, payloadSymbolCount } from './frame.js';
import {
  BANDWIDTH,
  BASEBAND_RATE,
  PREAMBLE_SAMPLES,
  SAMPLES_PER_SYMBOL,
  SYMBOL_COUNT,
} from './params.js';

/** Baseband history: 43 seconds, comfortably more than the longest message. */
const HISTORY = 2 ** 18;
const HISTORY_MASK = HISTORY - 1;

/** Share of the received energy a preamble sweep must explain to be considered. */
const DETECTION_THRESHOLD = 0.07;
/** Above this, chance is ruled out: a failed header means a real but garbled message. */
const CERTAIN_THRESHOLD = 0.2;

/** Movement at up to about 1 m/s shifts the pitch by this many Hz. */
const MAX_DOPPLER_HZ = 60;
/** Apparent shift of a preamble sweep, in baseband samples per Hz of pitch shift. */
const SKEW_PER_HZ = PREAMBLE_SAMPLES / BANDWIDTH;
const MAX_SKEW = Math.ceil(MAX_DOPPLER_HZ * SKEW_PER_HZ);

/** How long after a peak to keep looking for a stronger echo of the same preamble. */
const CLUSTER_SAMPLES = 128;
const MAX_CANDIDATES = 8;

/** Echoes at least this strong, relative to the main path, are added together. */
const MAX_PATHS = 3;
const MIN_PATH_STRENGTH = 0.25;

const TRACKING_OFFSET = 2; // Half a chip, in baseband samples.
const TIMING_GAIN = 0.15;
const DRIFT_GAIN = 0.01;

const UP_TEMPLATE = chirpTemplate(preambleUp());
const DOWN_TEMPLATE = chirpTemplate(preambleDown());
const DATA_TEMPLATES = Array.from({ length: SYMBOL_COUNT }, (_, value) =>
  chirpTemplate(dataChirp(value)),
);

class BasebandHistory {
  constructor() {
    this.re = new Float32Array(HISTORY);
    this.im = new Float32Array(HISTORY);
    this.length = 0;
  }

  push(re, im) {
    this.re[this.length & HISTORY_MASK] = re;
    this.im[this.length & HISTORY_MASK] = im;
    this.length++;
  }
}

/** Slides both preamble sweeps along the baseband, scoring every position. */
class PreambleCorrelator {
  constructor() {
    this.fft = new FFT(PREAMBLE_SAMPLES * 2);
    this.up = { spectrum: this.#spectrumOf(UP_TEMPLATE), scores: new Float32Array(HISTORY) };
    this.down = { spectrum: this.#spectrumOf(DOWN_TEMPLATE), scores: new Float32Array(HISTORY) };
    this.scored = 0; // Positions before this index have been scored.
  }

  #spectrumOf(template) {
    const re = new Float64Array(this.fft.size);
    const im = new Float64Array(this.fft.size);
    re.set(template.re);
    im.set(template.im);
    this.fft.forward(re, im);
    return { re, im };
  }

  advance(history) {
    const { size } = this.fft;
    while (this.scored + size <= history.length) {
      const re = new Float64Array(size);
      const im = new Float64Array(size);
      const energy = new Float64Array(size + 1);
      for (let i = 0; i < size; i++) {
        const position = (this.scored + i) & HISTORY_MASK;
        re[i] = history.re[position];
        im[i] = history.im[position];
        energy[i + 1] = energy[i] + re[i] * re[i] + im[i] * im[i];
      }
      this.fft.forward(re, im);
      this.#score(this.up, re, im, energy);
      this.#score(this.down, re, im, energy);
      this.scored += PREAMBLE_SAMPLES;
    }
  }

  #score({ spectrum, scores }, signalRe, signalIm, energy) {
    const { size } = this.fft;
    const re = new Float64Array(size);
    const im = new Float64Array(size);
    for (let i = 0; i < size; i++) {
      re[i] = signalRe[i] * spectrum.re[i] + signalIm[i] * spectrum.im[i];
      im[i] = signalIm[i] * spectrum.re[i] - signalRe[i] * spectrum.im[i];
    }
    this.fft.inverse(re, im);
    for (let lag = 0; lag < PREAMBLE_SAMPLES; lag++) {
      const available = (energy[lag + PREAMBLE_SAMPLES] - energy[lag]) * PREAMBLE_SAMPLES;
      const matched = re[lag] * re[lag] + im[lag] * im[lag];
      scores[(this.scored + lag) & HISTORY_MASK] = available > 1e-20 ? matched / available : 0;
    }
  }

  upAt(position) {
    return position < 0 ? 0 : this.up.scores[position & HISTORY_MASK];
  }

  downAt(position) {
    return this.down.scores[position & HISTORY_MASK];
  }
}

/** Copy one chirp out of the history with its pitch shift removed. */
function extractChirp(history, start, dopplerHz) {
  const re = new Float32Array(SAMPLES_PER_SYMBOL);
  const im = new Float32Array(SAMPLES_PER_SYMBOL);
  let energy = 0;
  for (let i = 0; i < SAMPLES_PER_SYMBOL; i++) {
    const position = (start + i) & HISTORY_MASK;
    const angle = (-2 * Math.PI * dopplerHz * i) / BASEBAND_RATE;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const sampleRe = history.re[position];
    const sampleIm = history.im[position];
    re[i] = sampleRe * cos - sampleIm * sin;
    im[i] = sampleRe * sin + sampleIm * cos;
    energy += sampleRe * sampleRe + sampleIm * sampleIm;
  }
  return { re, im, energy };
}

/** Share of a chirp's energy, from 0 to 1, explained by it carrying `value`. */
function matchQuality({ re, im, energy }, value) {
  if (energy < 1e-20) return 0;
  const template = DATA_TEMPLATES[value];
  let sumRe = 0;
  let sumIm = 0;
  for (let i = 0; i < SAMPLES_PER_SYMBOL; i++) {
    sumRe += re[i] * template.re[i] + im[i] * template.im[i];
    sumIm += im[i] * template.re[i] - re[i] * template.im[i];
  }
  return (sumRe * sumRe + sumIm * sumIm) / (energy * SAMPLES_PER_SYMBOL);
}

/** One possible message, followed chirp by chirp from a hypothesised start. */
class Reception {
  constructor({ start, dopplerHz, timeScale, paths }) {
    this.start = start;
    this.dopplerHz = dopplerHz;
    this.paths = paths;
    this.nextChirp = start + PREAMBLE_SAMPLES * 2 * timeScale;
    this.chirpSpacing = SAMPLES_PER_SYMBOL * timeScale;
    this.evidence = [];
  }

  /** Measure chirps until `count` have been collected or the audio runs out. */
  collect(history, count) {
    const margin = TRACKING_OFFSET + Math.max(0, ...this.paths.map((path) => path.delay)) + 1;
    while (this.evidence.length < count) {
      const start = Math.round(this.nextChirp);
      if (start + SAMPLES_PER_SYMBOL + margin > history.length) return false;

      const evidence = new Float32Array(SYMBOL_COUNT);
      for (const path of this.paths) {
        const chirp = extractChirp(history, start + path.delay, this.dopplerHz);
        for (let value = 0; value < SYMBOL_COUNT; value++) {
          evidence[value] += path.weight * matchQuality(chirp, value);
        }
      }
      this.evidence.push(evidence);
      const error = this.#timingError(history, start, evidence);
      this.chirpSpacing += DRIFT_GAIN * error;
      this.nextChirp += this.chirpSpacing + TIMING_GAIN * error;
    }
    return true;
  }

  /**
   * Follow clock drift by comparing slightly early and slightly late timing.
   * Averaging over every path matters: judged on one path alone, a nearby echo
   * looks like a timing error and steadily drags the receiver off the message.
   */
  #timingError(history, start, evidence) {
    let best = 0;
    let total = 0;
    for (let value = 0; value < SYMBOL_COUNT; value++) {
      total += evidence[value];
      if (evidence[value] > evidence[best]) best = value;
    }
    if (evidence[best] < 6 * (total / SYMBOL_COUNT)) return 0; // Too uncertain to trust.

    const qualityAt = (offset) =>
      this.paths.reduce((sum, path) => {
        const chirp = extractChirp(history, start + path.delay + offset, this.dopplerHz);
        return sum + path.weight * matchQuality(chirp, best);
      }, 0);
    const early = qualityAt(-TRACKING_OFFSET);
    const late = qualityAt(TRACKING_OFFSET);
    const middle = evidence[best];
    const curvature = early + late - 2 * middle;
    if (curvature >= 0) return 0;
    const offset = (TRACKING_OFFSET * (early - late)) / (2 * curvature);
    return Math.max(-TRACKING_OFFSET, Math.min(TRACKING_OFFSET, offset));
  }
}

/**
 * Emits events through `onEvent`:
 *   {type: 'incoming', id}              a header decoded, so a message is arriving
 *   {type: 'progress', id, fraction}    how much of it has arrived
 *   {type: 'message', id, text}         it decoded and its checksum matched
 *   {type: 'failed', id}                it was heard but could not be repaired
 */
export class Demodulator {
  #history = new BasebandHistory();
  #correlator = new PreambleCorrelator();
  #searched = 0;
  #clusters = [];
  #active = [];
  #nextId = 1;

  constructor({ band, sampleRate, onEvent }) {
    this.band = band;
    this.onEvent = onEvent;
    this.downconverter = new Downconverter({ sampleRate, centre: band.centre });
  }

  push(samples) {
    this.downconverter.push(samples, (re, im) => this.#history.push(re, im));
    this.#correlator.advance(this.#history);
    this.#searchForPreambles();
    this.#readHeaders();
    this.#readPayloads();
  }

  #searchForPreambles() {
    const lookahead = PREAMBLE_SAMPLES + CLUSTER_SAMPLES + 2 * MAX_SKEW + 1;
    const limit = this.#correlator.scored - lookahead;
    while (this.#searched < limit) {
      const position = this.#searched++;
      if (this.#correlator.upAt(position) < DETECTION_THRESHOLD) continue;
      const candidates = this.#candidatesNear(position);
      if (candidates.length === 0) continue;
      this.#clusters.push({
        attempts: candidates.map((candidate) => new Reception(candidate)),
        score: candidates[0].score,
      });
      this.#searched = position + CLUSTER_SAMPLES;
    }
  }

  /**
   * An up-sweep heard with its pitch raised seems early and a down-sweep late, by
   * the same skew, so pairing the two separates true timing from movement. Echoes make several
   * pairings plausible; each is tried, and the header checksum picks the winner.
   */
  #candidatesNear(position) {
    const ups = this.#peaks((p) => this.#correlator.upAt(p), position, position + CLUSTER_SAMPLES);
    const downs = this.#peaks(
      (p) => this.#correlator.downAt(p + PREAMBLE_SAMPLES),
      position - 2 * MAX_SKEW,
      position + CLUSTER_SAMPLES + 2 * MAX_SKEW,
    );

    const candidates = [];
    for (const up of ups) {
      for (const down of downs) {
        const skew = (down.position - up.position) / 2;
        if (Math.abs(skew) > MAX_SKEW) continue;
        const stationaryBias = 1 - 0.3 * (Math.abs(skew) / MAX_SKEW);
        const score = Math.sqrt(up.score * down.score) * stationaryBias;
        if (score < DETECTION_THRESHOLD) continue;
        // Movement (or a mismatched clock) that raises the pitch also shortens time.
        const dopplerHz = skew / SKEW_PER_HZ;
        const timeScale = 1 - dopplerHz / this.band.centre;
        candidates.push({
          start: (up.position + down.position + PREAMBLE_SAMPLES * (1 - timeScale)) / 2,
          dopplerHz,
          timeScale,
          skew,
          score,
        });
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    return candidates
      .slice(0, MAX_CANDIDATES)
      .map((main) => ({ ...main, paths: this.#pathsAround(main, candidates) }));
  }

  /** The main path plus its strongest echoes, weighted so the weights sum to one. */
  #pathsAround(main, candidates) {
    const paths = candidates
      .filter((other) => Math.abs(other.skew - main.skew) <= 1.5)
      .filter((other) => other.score >= MIN_PATH_STRENGTH * main.score)
      .slice(0, MAX_PATHS);
    const total = paths.reduce((sum, path) => sum + path.score, 0);
    return paths.map((path) => ({
      delay: Math.round(path.start - main.start),
      weight: path.score / total,
    }));
  }

  #peaks(scoreAt, from, to) {
    const peaks = [];
    for (let position = from; position < to; position++) {
      const score = scoreAt(position);
      if (score < DETECTION_THRESHOLD / 2) continue;
      if (score >= scoreAt(position - 1) && score > scoreAt(position + 1)) {
        peaks.push({ position, score });
      }
    }
    return peaks.sort((a, b) => b.score - a.score).slice(0, 5);
  }

  #readHeaders() {
    this.#clusters = this.#clusters.filter(({ attempts, score }) => {
      const complete = attempts.map((attempt) => attempt.collect(this.#history, HEADER_SYMBOLS));
      if (complete.includes(false)) return true;

      let best = null;
      for (const reception of attempts) {
        const header = decodeHeader(reception.evidence);
        if (header && (!best || header.score > best.header.score)) best = { reception, header };
      }
      if (best) {
        this.#begin(best);
      } else if (score >= CERTAIN_THRESHOLD && !this.#isReceiving(attempts[0].start)) {
        this.onEvent({ type: 'failed', id: this.#nextId++ });
      }
      return false;
    });
  }

  #isReceiving(start) {
    return this.#active.some((message) => start < message.reception.nextChirp);
  }

  #begin({ reception, header }) {
    const message = {
      id: this.#nextId++,
      reception,
      header,
      totalSymbols: HEADER_SYMBOLS + payloadSymbolCount(header.messageBytes),
    };
    this.#active.push(message);
    this.onEvent({ type: 'incoming', id: message.id });
  }

  #readPayloads() {
    this.#active = this.#active.filter(({ id, reception, header, totalSymbols }) => {
      if (!reception.collect(this.#history, totalSymbols)) {
        this.onEvent({ type: 'progress', id, fraction: reception.evidence.length / totalSymbols });
        return true;
      }
      const text = decodePayload(reception.evidence.slice(HEADER_SYMBOLS), header);
      this.onEvent(text === null ? { type: 'failed', id } : { type: 'message', id, text });
      return false;
    });
  }
}
