/**
 * Tell iOS what the page is doing with audio. Without 'playback', the iPhone's
 * silent switch mutes web audio; 'playback' in turn blocks the microphone.
 * Other browsers don't have this API and need nothing done.
 *
 * @param {'playback' | 'play-and-record' | 'auto'} type
 */
export function setAudioSession(type) {
  if ('audioSession' in navigator) navigator.audioSession.type = type;
}

/** An error whose message is written for the person using the page. */
export class AudioProblem extends Error {}
