/** Draws subtitles into the frames of a video. */
import type { VideoSample } from 'mediabunny';
import { readCues, type Cue } from './subtitles';

const loaded = new Map<string, Cue[]>();

/** Reads a subtitle file and keeps it under a short name, so job settings stay small. */
export async function loadCues(file: File): Promise<string> {
  const cues = await readCues(file);
  const id = `${loaded.size + 1}/${file.name}`;
  loaded.set(id, cues);
  return id;
}

export const cuesOf = (id: string): Cue[] => loaded.get(id) ?? [];

/** Splits text into lines that fit. */
function wrap(context: OffscreenCanvasRenderingContext2D, text: string, width: number): string[] {
  return text.split('\n').flatMap((line) => {
    const lines = [''];
    // Some languages do not put spaces between words.
    const parts = line.includes(' ') ? line.split(/(?<= )/) : [...line];
    for (const part of parts) {
      const longer = lines.at(-1)! + part;
      if (lines.at(-1) && context.measureText(longer.trimEnd()).width > width) lines.push(part);
      else lines[lines.length - 1] = longer;
    }
    return lines.map((made) => made.trim());
  });
}

/** Returns a step that adds the subtitles to each frame. Times in the video start at `from`. */
export function subtitleDrawer(id: string, width: number, height: number, from: number): (frame: VideoSample) => VideoSample | OffscreenCanvas {
  const cues = cuesOf(id);
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d', { alpha: false })!;
  const text = new OffscreenCanvas(width, height);
  const pen = text.getContext('2d')!;
  let shown = '';

  const write = (words: string) => {
    shown = words;
    const size = Math.max(10, Math.min(width, height) * 0.06);
    pen.clearRect(0, 0, width, height);
    pen.font = `${/<i>/.test(words) ? 'italic ' : ''}${/<b>/.test(words) ? 'bold' : '600'} ${size}px Arial, "Liberation Sans", sans-serif`;
    pen.textAlign = 'center';
    pen.textBaseline = 'alphabetic';
    pen.lineJoin = 'round';
    pen.lineWidth = size * 0.16;
    pen.strokeStyle = 'black';
    pen.fillStyle = 'white';
    const lines = wrap(pen, words.replace(/<[^>]*>/g, ''), width * 0.9);
    lines.forEach((line, i) => {
      const y = height - size * 0.9 - (lines.length - 1 - i) * size * 1.25;
      pen.strokeText(line, width / 2, y);
      pen.fillText(line, width / 2, y);
    });
  };

  return (frame) => {
    const time = frame.timestamp + from;
    const words = cues.filter(({ start, end }) => start <= time && time < end).map((cue) => cue.text).join('\n');
    // Frames without text go straight to the encoder.
    if (!words) return frame;
    if (words !== shown) write(words);
    frame.draw(context, 0, 0, width, height);
    context.drawImage(text, 0, 0);
    return canvas;
  };
}
