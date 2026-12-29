# Secret Messages

A static web page that sends text between phones as near-ultrasonic sound. One phone plays the message through its speaker and any phone listening nearby decodes it through its microphone. No server, pairing, account or build step.

## Using it

1. Open the page on both phones.
2. On one, choose **Receive** and tap **Start listening**. Allow the microphone.
3. On the other, type a message, turn the volume right up and tap **Send message**.

Start with the phones close together. The receiver listens to all three pitches at once, so only the sender chooses one:

| Pitch | Range | Notes |
| --- | --- | --- |
| Low | 16.5–18 kHz | Works on the most phones. Teenagers and children may hear it. |
| Standard | 18.5–20 kHz | Silent to almost everyone. The range Android uses for its near-ultrasound hardware tests. |
| High | 20.5–22 kHz | Above human hearing. Many phones can't play it or pick it up. |

Messages can be up to 200 bytes and travel at roughly 10 characters a second.

## Publishing on GitHub Pages

In the repository, go to **Settings → Pages**, set **Source** to **Deploy from a branch**, then choose the `main` branch and the `/ (root)` folder. Pages serves over HTTPS, which browsers require for microphone access.

## Limitations

- **It isn't encrypted.** Anyone nearby with the page open can read what is sent.
- **There is no acknowledgement.** The sender can't tell whether a message arrived.
- Some children, and most dogs and cats, can hear these pitches.
- Bluetooth headsets and speakers usually remove sound this high. Use the phone's own speaker and microphone.
- The page must stay open and on screen while listening. Phones stop the microphone in the background.

## How it works

**Modulation.** Chirp spread spectrum, the scheme LoRa radios use. Each symbol is a 42.7 ms sweep across 1.5 kHz, and its starting frequency carries six bits. A chirp has constant volume, so the speaker doesn't produce audible difference tones the way several simultaneous tones would. It also covers the whole band, so echoes and uneven speaker response weaken every symbol a little instead of wiping some out. A band-pass filter keeps leakage below the band under −80 dB.

**Framing.** A slow up-sweep and down-sweep mark the start. Comparing their arrival times separates true timing from the pitch shift caused by movement. A header follows with the length and checksums, then the UTF-8 text.

**Error correction.** Reed–Solomon over GF(64), so one misheard chirp is exactly one symbol error. Blocks are interleaved, and the least certain chirps are treated as erasures. A CRC-16 must match before a message is shown.

**Reception.** An audio worklet passes microphone samples to a worker, which filters out speech, finds the preamble, combines echoes and tracks clock drift.

| Path | Purpose |
| --- | --- |
| `js/modem/` | The modem. Pure JavaScript with no browser APIs, so it runs in Node. |
| `js/sender.js`, `js/receiver.js` | Speaker and microphone handling |
| `js/capture-worklet.js`, `js/decoder-worker.js` | Audio thread and decoding thread |
| `js/scope.js`, `js/sonogram-analyser.js` | The live display |
| `js/app.js` | Page behaviour |

Changing `js/modem/params.js` or the frame layout breaks compatibility with any phone still running an older copy.

## Development

Run it locally (microphone access works on `localhost` without HTTPS):

```bash
npm start
```

Run the tests, which send messages through simulated noise, echoes, movement and clock error (Node 22 or later, no dependencies to install):

```bash
npm test
```

The typeface is Barlow Semi Condensed, under the SIL Open Font License (`fonts/LICENSE.txt`).
