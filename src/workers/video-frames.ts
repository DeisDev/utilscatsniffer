import { ALL_FORMATS, BlobSource, CanvasSink, Input } from 'mediabunny';
import { outputSize, type AnimationOptions } from '../lib/image-options';
import { CodedError, type Context } from '../lib/rpc';
import type { Frames } from './animate';
import { reserveAnimation } from './measure';

/** Reads evenly spaced frames with the browser's own video decoder. */
export async function videoFrames(
  context: Context,
  blob: Blob,
  { start, end, fps }: { start: number; end: number; fps: number },
  options: AnimationOptions,
): Promise<Frames> {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
  const track = await input.getPrimaryVideoTrack().catch(() => null);
  if (!track || !(await track.canDecode())) throw new CodedError('unsupported');
  const [width, height] = outputSize(await track.getDisplayWidth(), await track.getDisplayHeight(), options.resize);
  const first = await track.getFirstTimestamp();
  const last = end > 0 ? Math.min(end, await track.computeDuration()) : await track.computeDuration();
  const times: number[] = [];
  for (let time = Math.max(start, first); time < last - 1e-3; time += 1 / fps) times.push(time);
  // Only a size search or playing backwards needs a frame again.
  const keep = options.mode === 'size' || options.reverse;
  await reserveAnimation(context, { width, height, frames: times.length }, keep ? 4 : 0, { ...options, resize: { ...options.resize, mode: 'none' } }, { video: true });

  const canvases = new CanvasSink(track, { width, height, fit: 'fill', poolSize: 2 }).canvasesAtTimestamps([...times]);
  const images: Uint8Array[] = [];
  let read = 0;
  let current: Uint8Array | undefined;
  /** Reads up to a frame. A gap in the video repeats the one before. */
  async function image(index: number) {
    while (read <= index) {
      const { value: result, done } = await canvases.next();
      if (result) {
        const canvas = result.canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
        current = new Uint8Array(canvas.getImageData(0, 0, width, height).data.buffer);
      }
      if (!current) {
        if (done) throw new CodedError('unsupported');
        times.shift();
        continue;
      }
      if (keep) images[read] = current;
      read++;
    }
    return keep ? images[index]! : current!;
  }
  // Finds out now whether the frames can be read, while there is still another way.
  await image(0);
  return {
    width,
    height,
    length: times.length,
    delays: times.map(() => 1000 / fps),
    // Size searches may ask for smaller frames than were read.
    async frame(index, toWidth, toHeight) {
      const data = await image(index);
      if (toWidth === width && toHeight === height) return data;
      const { loadRust } = await import('./decode');
      return (await loadRust()).resize(data, width, height, toWidth, toHeight, 'lanczos');
    },
    async samples(count) {
      const wanted = Array.from({ length: Math.min(count, times.length) }, (_, i) => times[Math.floor((i * times.length) / Math.min(count, times.length))]!);
      const found: Uint8Array[] = [];
      for await (const result of new CanvasSink(track, { width, height, fit: 'fill', poolSize: 1 }).canvasesAtTimestamps(wanted)) {
        if (!result) continue;
        const canvas = result.canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
        found.push(new Uint8Array(canvas.getImageData(0, 0, width, height).data.buffer));
      }
      return found;
    },
    free() {
      images.length = 0;
      void canvases.return();
    },
  };
}
