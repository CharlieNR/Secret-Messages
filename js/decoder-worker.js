/** Decodes off the main thread, listening to every band at once. */

import { Demodulator } from './modem/demodulator.js';
import { BANDS, bandSupportsRate } from './modem/params.js';
import { SonogramAnalyser } from './sonogram-analyser.js';

self.onmessage = ({ data: { sampleRate, audioPort } }) => {
  const analyser = new SonogramAnalyser(sampleRate);
  const demodulators = Object.values(BANDS)
    .filter((band) => bandSupportsRate(band, sampleRate))
    .map(
      (band) =>
        new Demodulator({
          band,
          sampleRate,
          onEvent: (event) => self.postMessage({ ...event, bandId: band.id }),
        }),
    );

  audioPort.onmessage = ({ data: samples }) => {
    const columns = analyser.push(samples);
    if (columns.length > 0) self.postMessage({ type: 'columns', columns });
    for (const demodulator of demodulators) demodulator.push(samples);
  };
};
