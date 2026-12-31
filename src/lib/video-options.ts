import type { Range } from './audio-options';

/** What is chosen for one video. */
export interface VideoExtra extends Range {
  /** Name of loaded subtitles that become part of the picture. */
  subtitles?: string;
}

export const videoFormats = ['mp4', 'webm', 'mkv', 'mov'] as const;
export type VideoFormat = (typeof videoFormats)[number];

export interface VideoOptions {
  format: VideoFormat;
  mode: 'quality' | 'size' | 'copy';
  quality: number;
  /** Megabytes. */
  target: number;
  mayShrink: boolean;
  /** `best` is ffmpeg, `fast` the browser's own encoder. */
  engine: 'auto' | 'best' | 'fast';
  effort: 'fast' | 'balanced' | 'small';
  /** Longest height in pixels, 0 keeps the size. */
  height: number;
  /** 0 keeps the frame rate. */
  fps: number;
  rotate: 0 | 90 | 180 | 270;
  audio: 'keep' | 'remove';
  audioBitrate: number;
  keepMetadata: boolean;
}

export const videoDefaults: VideoOptions = {
  format: 'mp4',
  mode: 'quality',
  quality: 75,
  target: 10,
  mayShrink: true,
  engine: 'auto',
  effort: 'balanced',
  height: 0,
  fps: 0,
  rotate: 0,
  audio: 'keep',
  audioBitrate: 128,
  keepMetadata: false,
};

export const videoHeights = [2160, 1440, 1080, 720, 480, 360, 240];

export const videoMime: Record<VideoFormat, string> = {
  mp4: 'video/mp4',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  mov: 'video/quicktime',
};

export interface VideoResult {
  blob: Blob;
  format: VideoOptions['format'];
  width: number;
  height: number;
  fits: boolean;
}
