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
  await reserveAnimation(context, { width, height, frames: times.length }, 4, { format: options.format, resize: { ...options.resize, mode: 'none' } });

  const sink = new CanvasSink(track, { width, height, fit: 'fill', poolSize: 2 });
  const images: Uint8Array[] = [];
  for await (const result of sink.canvasesAtTimestamps(times)) {
    if (!result) continue;
    const canvas = result.canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
    images.push(new Uint8Array(canvas.getImageData(0, 0, width, height).data.buffer));
  }
  if (!images.length) throw new CodedError('unsupported');
  return {
    width,
    height,
    length: images.length,
    delays: images.map(() => 1000 / fps),
    // Size searches may ask for smaller frames than were read.
    async frame(index, toWidth, toHeight) {
      if (toWidth === width && toHeight === height) return images[index]!;
      const { loadRust } = await import('./decode');
      return (await loadRust()).resize(images[index]!, width, height, toWidth, toHeight, 'lanczos');
    },
    free() {
      images.length = 0;
    },
  };
}
