/** Listens through the microphone: mic -> audio worklet -> decoder worker -> events. */

import { AudioProblem, setAudioSession } from './audio-session.js';
import { BANDS, bandSupportsRate } from './modem/params.js';

/** Voice processing treats near-ultrasound as noise and removes it, so turn it all off. */
const MICROPHONE = {
  audio: {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    channelCount: 1,
  },
};

const MICROPHONE_ERRORS = {
  NotAllowedError:
    'The microphone is blocked. Allow it for this site in your browser settings, then try again.',
  NotFoundError: 'No microphone found.',
  NotReadableError: 'Another app is using the microphone. Close it, then try again.',
};

async function openMicrophone() {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new AudioProblem('This browser can’t use the microphone here. Open the page over HTTPS.');
  }
  try {
    return await navigator.mediaDevices.getUserMedia(MICROPHONE);
  } catch (error) {
    throw new AudioProblem(MICROPHONE_ERRORS[error.name] ?? 'The microphone wouldn’t start.', {
      cause: error,
    });
  }
}

export class Receiver {
  #session = null;

  /**
   * @param {object} callbacks
   * @param {(event: object) => void} callbacks.onEvent  Demodulator events plus `columns`.
   * @param {(reason: string) => void} callbacks.onInterrupted  Listening ended by itself.
   */
  constructor({ onEvent, onInterrupted }) {
    this.onEvent = onEvent;
    this.onInterrupted = onInterrupted;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' || !this.#session) return;
      this.#session.context?.resume();
      this.#keepScreenOn(this.#session);
    });
  }

  get isListening() {
    return this.#session !== null;
  }

  /** @returns {Promise<string|null>} A warning to show, if something may hurt reception. */
  async start() {
    if (this.isListening) return null;
    const session = { stream: null, context: null, worker: null, wakeLock: null };
    this.#session = session;
    try {
      // The microphone comes first: on iOS, opening it can change the sample rate.
      setAudioSession('play-and-record');
      session.stream = await openMicrophone();
      if (this.#session !== session) return this.#release(session);

      const [track] = session.stream.getAudioTracks();
      track.onended = () => this.#interrupt(session, 'The microphone was disconnected.');

      session.context = new AudioContext();
      const { context } = session;
      const settings = track.getSettings();
      const sampleRate = Math.min(context.sampleRate, settings.sampleRate ?? Infinity);
      if (!bandSupportsRate(BANDS.standard, sampleRate)) {
        throw new AudioProblem(
          'This microphone can’t pick up sound that high. If you’re using a Bluetooth headset, disconnect it.',
        );
      }

      await context.audioWorklet.addModule(new URL('./capture-worklet.js', import.meta.url));
      await context.resume();
      if (this.#session !== session) return this.#release(session);

      session.worker = new Worker(new URL('./decoder-worker.js', import.meta.url), { type: 'module' });
      session.worker.onmessage = ({ data }) => this.onEvent(data);
      session.worker.onerror = () => this.#interrupt(session, 'The decoder stopped. Start again.');

      const { port1, port2 } = new MessageChannel();
      session.worker.postMessage(
        { sampleRate: Math.round(context.sampleRate), audioPort: port1 },
        [port1],
      );
      const capture = new AudioWorkletNode(context, 'capture', { channelCount: 1, channelCountMode: 'explicit' });
      capture.port.postMessage({ decoderPort: port2 }, [port2]);
      // The worklet outputs silence, but some browsers only run connected nodes.
      new MediaStreamAudioSourceNode(context, { mediaStream: session.stream })
        .connect(capture)
        .connect(context.destination);
      this.#keepScreenOn(session);

      const filtered = settings.echoCancellation === true || settings.noiseSuppression === true;
      return filtered ? 'Your browser is filtering the microphone, which may block messages.' : null;
    } catch (error) {
      const wasStopped = this.#session !== session;
      if (!wasStopped) this.#session = null;
      this.#release(session);
      if (wasStopped) return null; // Stopping mid-start makes the pending steps fail.
      throw error;
    }
  }

  stop() {
    const session = this.#session;
    if (!session) return;
    this.#session = null;
    this.#release(session);
  }

  #interrupt(session, reason) {
    if (this.#session !== session) return;
    this.stop();
    this.onInterrupted(reason);
  }

  #release({ stream, context, worker, wakeLock }) {
    for (const track of stream?.getTracks() ?? []) {
      track.onended = null;
      track.stop();
    }
    worker?.terminate();
    if (context && context.state !== 'closed') context.close();
    wakeLock?.release();
    if (!this.#session) setAudioSession('auto');
    return null;
  }

  /** Phones stop the microphone when the screen locks. */
  async #keepScreenOn(session) {
    try {
      const wakeLock = await navigator.wakeLock?.request('screen');
      if (this.#session === session) session.wakeLock = wakeLock;
      else wakeLock?.release();
    } catch {
      // Refused in low-power mode. Listening still works until the screen locks.
    }
  }
}
