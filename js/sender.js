/** Plays messages through the speaker. */

import { AudioProblem, setAudioSession } from './audio-session.js';
import { modulate } from './modem/modulator.js';
import { bandSupportsRate } from './modem/params.js';

const STOP_FADE_SECONDS = 0.03;
/** Audio still in the hardware buffer when playback "ends" would be cut off by closing. */
const DRAIN_MS = 250;

export class Sender {
  #playback = null;

  get isSending() {
    return this.#playback !== null;
  }

  /** Seconds of the message played so far. */
  get elapsed() {
    if (!this.#playback?.startedAt) return 0;
    const { context, startedAt } = this.#playback;
    return Math.max(0, context.currentTime - startedAt);
  }

  /**
   * Must be called from a tap or key press, or the browser will refuse to play.
   * @returns {Promise<boolean>} true if the whole message played, false if stopped.
   */
  async send(text, band) {
    if (this.isSending) throw new Error('Already sending');
    setAudioSession('playback');
    const context = new AudioContext();
    const playback = { context, startedAt: null, stopped: false, gain: null, source: null };
    this.#playback = playback;

    try {
      await context.resume();
      if (!bandSupportsRate(band, context.sampleRate)) {
        throw new AudioProblem('This device can’t play a pitch that high. Choose a lower one.');
      }
      const samples = modulate(text, { band, sampleRate: context.sampleRate });
      if (playback.stopped) return false;

      const buffer = context.createBuffer(1, samples.length, context.sampleRate);
      buffer.copyToChannel(samples, 0);
      playback.source = new AudioBufferSourceNode(context, { buffer });
      playback.gain = new GainNode(context);
      playback.source.connect(playback.gain).connect(context.destination);

      const ended = new Promise((resolve) => {
        playback.source.onended = resolve;
        // A phone call or locked screen freezes the context, and `onended` never fires.
        context.onstatechange = () => {
          if (context.state === 'running') return;
          playback.stopped = true;
          resolve();
        };
      });
      playback.startedAt = context.currentTime;
      playback.source.start(playback.startedAt);
      await ended;
      return !playback.stopped;
    } finally {
      this.#playback = null;
      setTimeout(() => context.close(), DRAIN_MS);
    }
  }

  /** Fades out rather than cutting off, because an abrupt stop makes an audible click. */
  stop() {
    const playback = this.#playback;
    if (!playback || playback.stopped) return;
    playback.stopped = true;
    if (!playback.source) return;
    const now = playback.context.currentTime;
    playback.gain.gain.setValueAtTime(1, now);
    playback.gain.gain.linearRampToValueAtTime(0, now + STOP_FADE_SECONDS);
    playback.source.stop(now + STOP_FADE_SECONDS);
  }
}
