import type { ImageWorker } from '../workers/image.worker';
import { zip } from './archive';
import { extension } from './files';
import { outputSize, type AnimationOptions, type ImageOptions, type ImageResult } from './image-options';
import { budget, mobile } from './memory';
import { CodedError, cores, Pool, type CallOptions } from './rpc';

export const imagePool = new Pool<ImageWorker>(
  () => new Worker(new URL('../workers/image.worker.ts', import.meta.url), { type: 'module' }),
  typeof navigator === 'undefined' ? 1 : cores(),
);

export async function convertImage(file: File, key: string, options: ImageOptions, call: CallOptions): Promise<ImageResult> {
  const isSvg = extension(file.name) === 'svg' || file.type === 'image/svg+xml';
  if (options.format === 'favicon') return websiteIcon(file, isSvg, options, call);
  if (isSvg && (options.format === 'same' || options.format === 'svg')) return shrinkSvg(file, options, call);
  if (isSvg) {
    // Workers cannot draw SVG. Drawing at the final size keeps edges sharp.
    const { blob, width, height } = await drawSvg(file, options);
    const result = await imagePool.call(
      'convert',
      [blob, `${file.name}.png`, `${key}-${width}x${height}`, { ...options, resize: { ...options.resize, mode: 'none' } }],
      { ...call, key },
    );
    return { ...result, sourcePreview: undefined };
  }
  return imagePool.call('convert', [file, file.name, key, options], { ...call, key });
}

async function websiteIcon(file: File, isSvg: boolean, options: ImageOptions, call: CallOptions): Promise<ImageResult> {
  const side = 512;
  const drawn = isSvg ? await drawSvg(file, { ...options, resize: { ...options.resize, mode: 'fit', width: side, height: side } }) : undefined;
  const { files, ...source } = await imagePool.call('icons', [drawn?.blob ?? file, drawn ? 'icon.png' : file.name, options], call);
  // Browsers that can show drawings get the sharpest icon that way.
  if (isSvg && !options.rotate && !options.flip) files.push({ name: 'icon.svg', blob: file });
  const links = [
    '<link rel="icon" href="/favicon.ico" sizes="32x32">',
    ...(files.some(({ name }) => name === 'icon.svg') ? ['<link rel="icon" href="/icon.svg" type="image/svg+xml">'] : []),
    '<link rel="apple-touch-icon" href="/apple-touch-icon.png">',
    '<link rel="manifest" href="/site.webmanifest">',
  ];
  const icons = [192, 512].map((size) => ({ src: `/icon-${size}.png`, sizes: `${size}x${size}`, type: 'image/png' }));
  files.push({ name: 'site.webmanifest', blob: new Blob([JSON.stringify({ icons }, null, 2)]) }, { name: 'head.html', blob: new Blob([links.join('\n'), '\n']) });
  return { ...source, blob: await zip(files), format: 'favicon', width: side, height: side, frames: 1, fits: true, resultPreview: files.find(({ name }) => name === 'icon-512.png')!.blob };
}

async function shrinkSvg(file: File, options: ImageOptions, call: CallOptions): Promise<ImageResult> {
  const { svg, width, height } = await readSvg(file);
  const { rotate, flip, resize } = options;
  const turned = rotate % 180 !== 0;
  const [toWidth, toHeight] = outputSize(turned ? height : width, turned ? width : height, { ...resize, enlarge: true });
  let text = new XMLSerializer().serializeToString(svg);
  if (rotate || flip || toWidth !== width || toHeight !== height) {
    if (!svg.hasAttribute('viewBox')) svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    const [boxWidth, boxHeight] = turned ? [height, width] : [width, height];
    const move = `${flip ? `translate(${boxWidth}) scale(-1 1) ` : ''}${{ 0: '', 90: `translate(${height}) rotate(90)`, 180: `translate(${width} ${height}) rotate(180)`, 270: `translate(0 ${width}) rotate(-90)` }[rotate]}`.trim();
    text = `<svg xmlns="http://www.w3.org/2000/svg" width="${toWidth}" height="${toHeight}" viewBox="0 0 ${boxWidth} ${boxHeight}" preserveAspectRatio="none"><g${move && ` transform="${move}"`}>${new XMLSerializer().serializeToString(svg)}</g></svg>`;
  }
  const made = await imagePool.call('shrinkSvg', [text], call);
  const untouched = !rotate && !flip && toWidth === width && toHeight === height && made.size >= file.size;
  return { blob: untouched ? file.slice(0, file.size, 'image/svg+xml') : made, format: 'svg', width: toWidth, height: toHeight, sourceWidth: width, sourceHeight: height, frames: 1, fits: true };
}

async function readSvg(file: File) {
  const text = await file.text();
  const svg = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
  if (svg.nodeName !== 'svg') throw new CodedError('decode');
  const box = (svg.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number);
  const length = (name: string) => (/^[\d.]+(px)?$/.test(svg.getAttribute(name) ?? '') ? parseFloat(svg.getAttribute(name)!) : undefined);
  const width = length('width') ?? box[2] ?? 300;
  const height = length('height') ?? (box[2] && box[3] ? (width * box[3]) / box[2] : 150);
  return { svg, width, height };
}

async function drawSvg(file: File, options: ImageOptions) {
  const { svg, width, height } = await readSvg(file);
  // A drawing without a fixed size has none in Firefox, which then draws nothing.
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  const [toWidth, toHeight] = outputSize(width, height, { ...options.resize, enlarge: true });
  if (!budget.allows(100e6 + toWidth * toHeight * 12)) throw new CodedError('tooLarge');
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode().catch(() => {
      throw new CodedError('decode');
    });
    const canvas = new OffscreenCanvas(toWidth, toHeight);
    canvas.getContext('2d')!.drawImage(image, 0, 0, toWidth, toHeight);
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    canvas.width = canvas.height = 0;
    return { blob, width: toWidth, height: toHeight };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export const convertAnimation = (file: File, key: string, options: AnimationOptions, call: CallOptions) =>
  imagePool.call('animation', [file, file.name, key, options], { ...call, key });

export const picturesToAnimation = (files: File[], delay: number, options: AnimationOptions, call: CallOptions) =>
  imagePool.call('imagesToAnimation', [files.map((file) => ({ blob: file, name: file.name })), delay, options], call);

export async function videoToAnimation(
  file: File,
  range: { start: number; end: number },
  fps: number,
  options: AnimationOptions,
  call: CallOptions & { onLoading?: (loading: boolean) => void },
): Promise<ImageResult> {
  try {
    return await imagePool.call('videoToAnimation', [file, { ...range, fps }, options], call);
  } catch (error) {
    if (!(error instanceof CodedError) || error.code !== 'unsupported') throw error;
  }
  // The browser cannot read this video, so ffmpeg unpacks the frames.
  const { probeWithFfmpeg, runFfmpeg } = await import('./ffmpeg');
  const details = await probeWithFfmpeg(file, file.name, call.signal);
  const [width, height] = outputSize(details.width, details.height, options.resize);
  const length = (range.end || details.duration) - range.start;
  const size = width * height * 4;
  const count = Math.max(1, Math.ceil(length * fps));
  // Unpacked frames are big, so they move out of ffmpeg's memory a few at a time.
  const some = Math.max(1, Math.floor((mobile ? 64e6 : 400e6) / size));
  const parts: Blob[] = [];
  for (let from = 0; from < count; from += some) {
    const { blob } = await runFfmpeg({
      signal: call.signal,
      onLoading: call.onLoading,
      onProgress: (value) => call.onProgress?.((0.5 * Math.min(count, from + some * value)) / count),
      input: file,
      name: file.name,
      passes: [['-ss', String(range.start + from / fps), '-i', 'INPUT', '-an', '-vf', `fps=${fps},scale=${width}:${height}`, '-frames:v', String(Math.min(some, count - from)), '-pix_fmt', 'rgba', '-f', 'rawvideo', 'frames.raw']],
      output: 'frames.raw',
      duration: some / fps,
      // They are copied once.
      memory: 250e6 + size * Math.min(some, count) * 2,
    });
    // The video can end a little early.
    if (!blob.size) break;
    parts.push(blob);
  }
  return imagePool.call('rawToAnimation', [new Blob(parts), width, height, fps, { ...options, resize: { ...options.resize, mode: 'none' } }], {
    ...call,
    onProgress: (value) => call.onProgress?.(0.5 + value * 0.5),
  });
}
