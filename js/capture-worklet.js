/** Runs on the audio thread: batches microphone samples and hands them to the decoder. */

const BATCH_SIZE = 1024;

class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.batch = new Float32Array(BATCH_SIZE);
    this.filled = 0;
    this.decoder = null;
    this.port.onmessage = ({ data }) => {
      this.decoder = data.decoderPort;
    };
  }

  process([input]) {
    const samples = input[0];
    if (!samples || !this.decoder) return true;
    let offset = 0;
    while (offset < samples.length) {
      const count = Math.min(samples.length - offset, BATCH_SIZE - this.filled);
      this.batch.set(samples.subarray(offset, offset + count), this.filled);
      this.filled += count;
      offset += count;
      if (this.filled === BATCH_SIZE) {
        this.decoder.postMessage(this.batch, [this.batch.buffer]);
        this.batch = new Float32Array(BATCH_SIZE);
        this.filled = 0;
      }
    }
    return true;
  }
}

registerProcessor('capture', CaptureProcessor);
