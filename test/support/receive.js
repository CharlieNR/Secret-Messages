import { Demodulator } from '../../js/modem/demodulator.js';
import { modulate } from '../../js/modem/modulator.js';
import { BANDS } from '../../js/modem/params.js';
import { feed, transmit } from './channel.js';

/** Send `text` through a simulated channel and return every demodulator event. */
export function exchange(text, { band = BANDS.standard, sampleRate = 48000, ...channel } = {}) {
  const waveform = modulate(text, { band, sampleRate });
  return listen(transmit(waveform, { sampleRate, ...channel }), {
    band,
    sampleRate: channel.receiverRate ?? sampleRate,
  });
}

export function listen(audio, { band = BANDS.standard, sampleRate = 48000, chunkSize } = {}) {
  const events = [];
  const demodulator = new Demodulator({ band, sampleRate, onEvent: (event) => events.push(event) });
  feed(demodulator, audio, chunkSize);
  return events;
}

export const messagesIn = (events) =>
  events.filter((event) => event.type === 'message').map((event) => event.text);
