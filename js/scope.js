/** The screen: pitch runs upwards and time runs across. */

import { BANDWIDTH, SYMBOL_COUNT } from './modem/params.js';
import {
  COLUMN_ROWS,
  COLUMN_SECONDS,
  SCOPE_MAX_HZ,
  SCOPE_MIN_HZ,
} from './sonogram-analyser.js';

const VIEW_SECONDS = 3;
const VIEW_COLUMNS = Math.round(VIEW_SECONDS / COLUMN_SECONDS);
const TICKS_HZ = [17000, 18000, 19000, 20000, 21000, 22000];

/** Straight strokes that make up a chirp: [start, end] as [fraction of duration, fraction of band]. */
function chirpStrokes(chirp) {
  if (chirp.kind === 'up') return [[[0, 0], [1, 1]]];
  if (chirp.kind === 'down') return [[[0, 1], [1, 0]]];
  const shift = chirp.value / SYMBOL_COUNT;
  if (shift === 0) return [[[0, 0], [1, 1]]];
  return [
    [[0, shift], [1 - shift, 1]],
    [[1 - shift, 0], [1, shift]],
  ];
}

export class Scope {
  #columnsSeen = 0;

  constructor(canvas) {
    this.canvas = canvas;
    this.context = canvas.getContext('2d');
    this.redraw = () => {};

    const style = getComputedStyle(canvas);
    this.colours = {
      grid: style.getPropertyValue('--scope-grid'),
      band: style.getPropertyValue('--scope-band'),
      signal: style.getPropertyValue('--signal'),
    };

    // One pixel per measurement, used as a ring buffer and stretched to fit.
    this.history = document.createElement('canvas');
    this.history.width = VIEW_COLUMNS;
    this.history.height = COLUMN_ROWS;
    this.historyContext = this.history.getContext('2d');
    this.signalRgb = this.#toRgb(this.colours.signal);

    new ResizeObserver(() => {
      const scale = window.devicePixelRatio || 1;
      canvas.width = Math.round(canvas.clientWidth * scale);
      canvas.height = Math.round(canvas.clientHeight * scale);
      this.redraw();
    }).observe(canvas);
  }

  #toRgb(colour) {
    this.historyContext.fillStyle = colour;
    this.historyContext.fillRect(0, 0, 1, 1);
    const [r, g, b] = this.historyContext.getImageData(0, 0, 1, 1).data;
    this.historyContext.clearRect(0, 0, 1, 1);
    return [r, g, b];
  }

  #y(hz) {
    return this.canvas.height * (1 - (hz - SCOPE_MIN_HZ) / (SCOPE_MAX_HZ - SCOPE_MIN_HZ));
  }

  #drawBackground() {
    const { context, canvas, colours } = this;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = colours.grid;
    const thickness = Math.max(1, Math.round(window.devicePixelRatio || 1));
    for (const hz of TICKS_HZ) context.fillRect(0, Math.round(this.#y(hz)), canvas.width, thickness);
  }

  /**
   * Draw the chirps a message is made of.
   * @param {object[]} chirps
   * @param {{centre: number}} band
   * @param {number|null} playedSeconds  Null when not playing.
   */
  showMessage(chirps, band, playedSeconds = null) {
    this.redraw = () => {
      this.#drawBackground();
      const { context, canvas, colours } = this;
      const bandTop = this.#y(band.centre + BANDWIDTH / 2);
      const bandHeight = this.#y(band.centre - BANDWIDTH / 2) - bandTop;
      context.fillStyle = colours.band;
      context.fillRect(0, bandTop, canvas.width, bandHeight);

      // The playhead crosses to the middle, then the message scrolls beneath it.
      const played = playedSeconds ?? 0;
      const viewStart = Math.max(0, played - VIEW_SECONDS / 2);
      const x = (seconds) => ((seconds - viewStart) / VIEW_SECONDS) * canvas.width;

      context.strokeStyle = colours.signal;
      context.lineWidth = Math.max(1.5, canvas.height / 160);
      context.lineCap = 'round';
      let start = 0;
      for (const chirp of chirps) {
        const end = start + chirp.seconds;
        if (end > viewStart && start < viewStart + VIEW_SECONDS) {
          context.globalAlpha = playedSeconds === null || start <= played ? 1 : 0.35;
          context.beginPath();
          for (const [from, to] of chirpStrokes(chirp)) {
            context.moveTo(x(start + from[0] * chirp.seconds), bandTop + bandHeight * (1 - from[1]));
            context.lineTo(x(start + to[0] * chirp.seconds), bandTop + bandHeight * (1 - to[1]));
          }
          context.stroke();
        }
        start = end;
      }
      context.globalAlpha = 1;
    };
    this.redraw();
  }

  /** Switch to the live microphone view, starting from a blank screen. */
  showMicrophone() {
    this.historyContext.clearRect(0, 0, VIEW_COLUMNS, COLUMN_ROWS);
    this.#columnsSeen = 0;
    this.redraw = () => {
      this.#drawBackground();
      const { context, canvas, history } = this;
      const oldest = this.#columnsSeen % VIEW_COLUMNS;
      const split = ((VIEW_COLUMNS - oldest) / VIEW_COLUMNS) * canvas.width;
      if (oldest < VIEW_COLUMNS) {
        context.drawImage(
          history, oldest, 0, VIEW_COLUMNS - oldest, COLUMN_ROWS, 0, 0, split, canvas.height,
        );
      }
      if (oldest > 0) {
        context.drawImage(
          history, 0, 0, oldest, COLUMN_ROWS, split, 0, canvas.width - split, canvas.height,
        );
      }
    };
    this.redraw();
  }

  /** @param {Uint8Array[]} columns */
  addColumns(columns) {
    const [r, g, b] = this.signalRgb;
    for (const column of columns) {
      const image = this.historyContext.createImageData(1, COLUMN_ROWS);
      column.forEach((brightness, row) => {
        image.data.set([r, g, b, brightness], (COLUMN_ROWS - 1 - row) * 4);
      });
      this.historyContext.putImageData(image, this.#columnsSeen % VIEW_COLUMNS, 0);
      this.#columnsSeen++;
    }
    this.redraw();
  }
}
