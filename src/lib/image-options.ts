export const imageFormats = ['webp', 'jpeg', 'png', 'avif', 'jxl', 'gif', 'ico', 'bmp', 'tiff', 'tga', 'qoi', 'svg', 'favicon'] as const;
export type ImageFormat = (typeof imageFormats)[number];

export interface ResizeOptions {
  mode: 'none' | 'percent' | 'fit' | 'exact';
  percent: number;
  /** Pixels; empty follows the other side. */
  width: number | null;
  height: number | null;
  filter: 'lanczos' | 'mitchell' | 'bilinear' | 'nearest';
  enlarge: boolean;
}

export interface ImageOptions {
  format: ImageFormat | 'same';
  mode: 'quality' | 'size';
  quality: number;
  /** Megabytes. */
  target: number;
  mayShrink: boolean;
  lossless: boolean;
  effort: 'fast' | 'balanced' | 'small';
  colors: number;
  dither: number;
  background: string;
  keepExif: boolean;
  rotate: 0 | 90 | 180 | 270;
  flip: boolean;
  /** How a picture is traced to SVG. Detail goes from 1 to 100. */
  detail: number;
  shapes: 'curves' | 'lines' | 'pixels';
  /** The most colors a drawing has, or 0 to let the picture decide. */
  inks: number;
  resize: ResizeOptions;
}

export interface AnimationOptions {
  format: 'gif' | 'webp';
  mode: 'quality' | 'size';
  quality: number;
  target: number;
  mayShrink: boolean;
  /** 0 picks a number that suits the quality. */
  colors: number;
  dither: number;
  framePalettes: boolean;
  /** Playback speed in percent. */
  speed: number;
  /** 0 keeps every frame. */
  fps: number;
  reverse: boolean;
  /** 0 repeats forever, -1 plays once. */
  loops: number;
  resize: ResizeOptions;
}

export const resizeDefaults: ResizeOptions = {
  mode: 'none',
  percent: 50,
  width: null,
  height: null,
  filter: 'lanczos',
  enlarge: false,
};

export const imageDefaults: ImageOptions = {
  format: 'webp',
  mode: 'quality',
  quality: 80,
  target: 1,
  mayShrink: true,
  lossless: false,
  effort: 'balanced',
  colors: 256,
  dither: 1,
  background: '#ffffff',
  keepExif: false,
  rotate: 0,
  flip: false,
  detail: 70,
  shapes: 'curves',
  inks: 0,
  resize: resizeDefaults,
};

export const animationDefaults: AnimationOptions = {
  format: 'gif',
  mode: 'quality',
  quality: 80,
  target: 8,
  mayShrink: true,
  colors: 0,
  dither: 0.8,
  framePalettes: false,
  speed: 100,
  fps: 0,
  reverse: false,
  loops: 0,
  resize: resizeDefaults,
};

export const lossyFormats: readonly string[] = ['webp', 'jpeg', 'avif', 'jxl', 'png'];
export const opaqueFormats: readonly string[] = ['jpeg'];
export const exifFormats: readonly string[] = ['jpeg', 'png', 'webp'];
/** Formats every current browser can show. */
export const viewable: readonly string[] = ['webp', 'jpeg', 'png', 'avif', 'gif', 'ico', 'bmp', 'svg'];

export const imageExtension = (format: string) => (format === 'jpeg' ? 'jpg' : format === 'favicon' ? 'zip' : format);

const mime: Record<string, string> = { ico: 'image/x-icon', tga: 'image/x-tga', qoi: 'image/qoi', svg: 'image/svg+xml' };
export const imageMime = (format: string) => mime[format] ?? `image/${format}`;

/** Output size in pixels for a resize setting. */
export function outputSize(width: number, height: number, options: ResizeOptions): [number, number] {
  let to: [number, number] = [width, height];
  const { mode, percent } = options;
  const wantedWidth = options.width || undefined;
  const wantedHeight = options.height || undefined;
  if (mode === 'percent') {
    to = [(width * percent) / 100, (height * percent) / 100];
  } else if (mode === 'fit' && (wantedWidth || wantedHeight)) {
    let scale = Math.min((wantedWidth ?? Infinity) / width, (wantedHeight ?? Infinity) / height);
    if (!options.enlarge) scale = Math.min(1, scale);
    to = [width * scale, height * scale];
  } else if (mode === 'exact' && (wantedWidth || wantedHeight)) {
    to = [wantedWidth ?? (width * wantedHeight!) / height, wantedHeight ?? (height * wantedWidth!) / width];
  }
  return [Math.max(1, Math.round(to[0])), Math.max(1, Math.round(to[1]))];
}

export interface ImageResult {
  blob: Blob;
  format: string;
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  frames: number;
  /** Quality the size search settled on. */
  quality?: number;
  /** False when even the smallest attempt is over the target. */
  fits: boolean;
  /** Only the first frame was kept. */
  flattened?: boolean;
  /** PNG copies for formats the browser cannot show. */
  sourcePreview?: Blob;
  resultPreview?: Blob;
}
