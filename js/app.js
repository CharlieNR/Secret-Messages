/** Connects the page to the sender, the receiver and the scope. */

import { AudioProblem } from './audio-session.js';
import { MAX_MESSAGE_BYTES, byteLength } from './modem/frame.js';
import { chirpSequence, sequenceSeconds } from './modem/modulator.js';
import { BANDS } from './modem/params.js';
import { Receiver } from './receiver.js';
import { Scope } from './scope.js';
import { Sender } from './sender.js';

const PITCH_HINTS = {
  low: '16.5 to 18 kHz. Works on the most phones, but teenagers and children may hear it.',
  standard: '18.5 to 20 kHz. Silent to almost everyone.',
  high: '20.5 to 22 kHz. Above human hearing, but many phones can’t play it or pick it up.',
};
const SEND_HINT = 'Turn the volume right up, and disconnect headphones and Bluetooth speakers.';
const RECEIVE_HINT = 'Put the phones close together, then tap Start listening before the other phone sends.';
const LISTENING_HINT = 'Listening for every pitch. Keep this page open.';

const element = (id) => document.getElementById(id);
const tabs = { send: element('tab-send'), receive: element('tab-receive') };
const panels = { send: element('panel-send'), receive: element('panel-receive') };
const messageInput = element('message');
const pitchField = element('pitch');
const sendButton = element('send-button');
const listenButton = element('listen-button');
const receiveProgress = element('receive-progress');
const messageList = element('messages');
const scopeNote = element('scope-note');

const scope = new Scope(element('scope'));
const sender = new Sender();
const receiver = new Receiver({ onEvent: handleReceiverEvent, onInterrupted: handleInterruption });

let mode = 'send';
let resumeListening = false;
let arrivingId = null;

function setStatus(id, text, { isError = false } = {}) {
  const status = element(id);
  status.textContent = text;
  status.classList.toggle('is-error', isError);
}

/** Show expected problems as written; anything else is a bug worth logging. */
function describeError(error) {
  if (error instanceof AudioProblem) return error.message;
  console.error(error);
  return 'Something went wrong with the audio. Reload the page and try again.';
}

/* Modes */

function selectMode(next) {
  if (next === mode) return;
  mode = next;
  for (const name of Object.keys(tabs)) {
    tabs[name].setAttribute('aria-selected', String(name === mode));
    tabs[name].tabIndex = name === mode ? 0 : -1;
    panels[name].hidden = name !== mode;
  }
  if (mode === 'send') {
    // A live microphone makes phones play sound quietly, so never do both at once.
    resumeListening = receiver.isListening;
    stopListening();
    renderDraft();
  } else {
    sender.stop();
    scope.showMicrophone();
    renderListening();
    if (resumeListening) startListening();
  }
}

for (const [name, tab] of Object.entries(tabs)) {
  tab.addEventListener('click', () => selectMode(name));
  tab.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const other = name === 'send' ? 'receive' : 'send';
    selectMode(other);
    tabs[other].focus();
  });
}

/* Sending */

const selectedBand = () => BANDS[pitchField.querySelector('input:checked').value];

function describeLength(bytes, chirps) {
  if (bytes === 0) return `Up to ${MAX_MESSAGE_BYTES} characters. Emoji and accents use extra.`;
  if (bytes > MAX_MESSAGE_BYTES) return `Too long by ${bytes - MAX_MESSAGE_BYTES}. Shorten it to send.`;
  return `Takes about ${Math.ceil(sequenceSeconds(chirps))} seconds to send.`;
}

function renderDraft() {
  if (sender.isSending) return;
  const text = messageInput.value.trim();
  const bytes = byteLength(text);
  const canSend = bytes > 0 && bytes <= MAX_MESSAGE_BYTES;
  const chirps = canSend ? chirpSequence(text) : [];
  const band = selectedBand();

  const length = element('message-length');
  length.textContent = describeLength(bytes, chirps);
  length.classList.toggle('is-error', bytes > MAX_MESSAGE_BYTES);
  element('pitch-hint').textContent = PITCH_HINTS[band.id];
  sendButton.disabled = !canSend;
  if (mode === 'send') {
    scopeNote.textContent = bytes === 0 ? 'Your message will appear here as sound' : '';
    scope.showMessage(chirps, band);
  }
}

function renderSending(isSending) {
  messageInput.readOnly = isSending;
  pitchField.disabled = isSending;
  sendButton.textContent = isSending ? 'Stop' : 'Send message';
  sendButton.classList.toggle('is-active', isSending);
}

async function sendMessage() {
  const text = messageInput.value.trim();
  const band = selectedBand();
  const chirps = chirpSequence(text);

  const animate = () => {
    if (!sender.isSending || mode !== 'send') return;
    scope.showMessage(chirps, band, sender.elapsed);
    requestAnimationFrame(animate);
  };

  try {
    const finished = sender.send(text, band);
    renderSending(true);
    setStatus('send-status', 'Sending. Keep the phones still.');
    requestAnimationFrame(animate);
    setStatus(
      'send-status',
      (await finished) ? 'Sent. If it didn’t arrive, move the phones closer and send it again.' : 'Stopped.',
    );
  } catch (error) {
    setStatus('send-status', describeError(error), { isError: true });
  } finally {
    renderSending(false);
    renderDraft();
  }
}

panels.send.addEventListener('submit', (event) => {
  event.preventDefault();
  if (sender.isSending) sender.stop();
  else if (!sendButton.disabled) sendMessage();
});
messageInput.addEventListener('input', () => {
  setStatus('send-status', SEND_HINT);
  renderDraft();
});
messageInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) panels.send.requestSubmit();
});
pitchField.addEventListener('change', renderDraft);

/* Receiving */

function renderListening() {
  const { isListening } = receiver;
  listenButton.textContent = isListening ? 'Stop listening' : 'Start listening';
  listenButton.classList.toggle('is-active', isListening);
  if (mode === 'receive') scopeNote.textContent = isListening ? '' : 'Microphone off';
}

function clearProgress() {
  arrivingId = null;
  receiveProgress.hidden = true;
}

async function startListening() {
  resumeListening = false;
  scope.showMicrophone();
  const starting = receiver.start();
  setStatus('receive-status', 'Starting the microphone…');
  renderListening();
  try {
    const warning = await starting;
    if (receiver.isListening) setStatus('receive-status', warning ?? LISTENING_HINT);
  } catch (error) {
    setStatus('receive-status', describeError(error), { isError: true });
  }
  renderListening();
}

function stopListening() {
  receiver.stop();
  clearProgress();
  setStatus('receive-status', RECEIVE_HINT);
  renderListening();
}

function handleInterruption(reason) {
  clearProgress();
  renderListening();
  setStatus('receive-status', reason, { isError: true });
}

function handleReceiverEvent(event) {
  if (!receiver.isListening) return; // Left over from before listening stopped.
  if (event.type === 'columns') {
    scope.addColumns(event.columns);
    return;
  }

  const id = `${event.bandId}-${event.id}`;
  switch (event.type) {
    case 'incoming':
      arrivingId = id;
      receiveProgress.value = 0;
      receiveProgress.hidden = false;
      setStatus('receive-status', 'A message is arriving. Keep the phones still.');
      break;
    case 'progress':
      if (id === arrivingId) receiveProgress.value = event.fraction;
      break;
    case 'message':
      if (id === arrivingId) clearProgress();
      addMessage(event.text);
      setStatus('receive-status', LISTENING_HINT);
      break;
    case 'failed':
      if (arrivingId !== null && id !== arrivingId) break;
      clearProgress();
      setStatus(
        'receive-status',
        'Heard a message but couldn’t read it. Move the phones closer and ask them to send it again.',
        { isError: true },
      );
      break;
  }
}

function addMessage(text) {
  const item = element('message-template').content.cloneNode(true);
  const now = new Date();
  item.querySelector('.message-text').textContent = text;
  const time = item.querySelector('time');
  time.dateTime = now.toISOString();
  time.textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const copyButton = item.querySelector('button');
  copyButton.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text);
      copyButton.textContent = 'Copied';
    } catch {
      copyButton.textContent = 'Couldn’t copy';
    }
    setTimeout(() => {
      copyButton.textContent = 'Copy';
    }, 2000);
  });
  messageList.prepend(item);
  element('messages-empty').hidden = true;
}

listenButton.addEventListener('click', () => {
  if (receiver.isListening) stopListening();
  else startListening();
});

setStatus('send-status', SEND_HINT);
setStatus('receive-status', RECEIVE_HINT);
renderListening();
renderDraft();
