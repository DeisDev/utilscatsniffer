export const audioFormats = ['mp3', 'wav', 'flac', 'ogg', 'opus', 'm4a', 'alac', 'aiff', 'wma'] as const;
export type AudioFormat = (typeof audioFormats)[number];

export interface AudioOptions {
  format: AudioFormat;
  mode: 'quality' | 'size';
  /** Kilobits per second. */
  bitrate: number;
  variable: boolean;
  /** Megabytes. */
  target: number;
  depth: 'u8' | 's16' | 's24' | 's32' | 'f32';
  /** Hz, 0 keeps the source rate. */
  rate: number;
  /** 0 same, 1 mono, 2 stereo, 3 only left, 4 only right. */
  channels: number;
  gain: number;
  normalize: 'off' | 'peak' | 'loudness';
  peakTarget: number;
  loudnessTarget: number;
  fadeIn: number;
  fadeOut: number;
  dither: boolean;
  keepTags: boolean;
}

/** Part of the file to keep, in seconds. An end of 0 means the end of the file. */
export interface Range {
  start: number;
  end: number;
}

export const audioDefaults: AudioOptions = {
  format: 'mp3',
  mode: 'quality',
  bitrate: 192,
  variable: false,
  target: 5,
  depth: 's16',
  rate: 0,
  channels: 0,
  gain: 0,
  normalize: 'off',
  peakTarget: -1,
  loudnessTarget: -14,
  fadeIn: 0,
  fadeOut: 0,
  dither: true,
  keepTags: true,
};

export const lossyAudio: readonly string[] = ['mp3', 'ogg', 'opus', 'm4a', 'wma'];

export const depths: Partial<Record<AudioFormat, AudioOptions['depth'][]>> = {
  wav: ['u8', 's16', 's24', 's32', 'f32'],
  aiff: ['s16', 's24'],
  flac: ['s16', 's24'],
  alac: ['s16', 's24'],
};

/** Highest bit rate each format takes, in kbit/s. */
export const maxBitrate: Partial<Record<AudioFormat, number>> = { mp3: 320, ogg: 500, opus: 510, m4a: 320, wma: 320 };

export const audioExtension = (format: AudioFormat) => (format === 'alac' ? 'm4a' : format === 'aiff' ? 'aif' : format);

export const audioMime: Record<AudioFormat, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  m4a: 'audio/mp4',
  alac: 'audio/mp4',
  aiff: 'audio/aiff',
  wma: 'audio/x-ms-wma',
};

export interface AudioResult {
  blob: Blob;
  format: AudioFormat;
  rate: number;
  channels: number;
  /** Samples cut off at full volume. */
  clipped: number;
  bitrate?: number;
  fits: boolean;
}

export interface AudioDetails {
  codec: string;
  rate: number;
  channels: number;
  bits: number;
  duration: number;
}

export interface AudioAnalysis {
  peaks: Float32Array;
  duration: number;
  loudness: number;
  peak: number;
}
