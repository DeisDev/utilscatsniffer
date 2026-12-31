/** File lists of each tool. Shared here so results survive a visit to another page. */
import { convertAudio } from './audio';
import { audioDefaults, type AudioOptions, type AudioResult, type Range } from './audio-options';
import type { MediaDetails } from './ffmpeg';
import { toolFor } from './files';
import { convertAnimation, convertImage, videoToAnimation } from './images';
import { animationDefaults, imageDefaults, type AnimationOptions, type ImageOptions, type ImageResult } from './image-options';
import { convertFont, fontDefaults, type FontOptions, type FontResult } from './fonts';
import { JobList } from './jobs.svelte';
import { convertOffice } from './office';
import { officeDefaults, type OfficeFormat, type OfficeKind, type OfficeOptions, type OfficeResult } from './office-options';
import { scan } from './scan';
import { scanDefaults, type ScanOptions, type ScanResult } from './scan-options';
import { convertSubtitles, subtitleDefaults, type SubtitleOptions, type SubtitleResult } from './subtitles';
import { convertVideo, probeVideo } from './video';
import { videoDefaults, type VideoExtra, type VideoOptions, type VideoResult } from './video-options';

export const images = new JobList<ImageResult, ImageOptions>('images', imageDefaults, (job, options, call) =>
  convertImage(job.file, job.id, options, call),
);

export const gifs = new JobList<ImageResult, AnimationOptions>('gif', animationDefaults, (job, options, call) =>
  convertAnimation(job.file, job.id, options, call),
);

export const audio = new JobList<AudioResult, AudioOptions, Range>(
  'audio',
  audioDefaults,
  (job, options, call, range) => convertAudio(job.file, options, range, call),
  () => ({ start: 0, end: 0 }),
);

const office = (kind: OfficeKind, format: OfficeFormat) =>
  new JobList<OfficeResult, OfficeOptions>(kind, officeDefaults(format), (job, options, call) => convertOffice(job.file, kind, options, call));

export const documents = office('documents', 'pdf');
export const slides = office('slides', 'pdf');
export const sheets = office('sheets', 'xlsx');

export const subtitles = new JobList<SubtitleResult, SubtitleOptions>('subtitles', subtitleDefaults, (job, options, call) =>
  convertSubtitles(job.file, options, toolFor(job.file) === 'video', call),
);

export const fonts = new JobList<FontResult, FontOptions>('fonts', fontDefaults, (job, options) => convertFont(job.file, options));

export const scans = new JobList<ScanResult, ScanOptions>('scans', scanDefaults, (job, options, call) => scan(job.file, options, call));

const videoDetails = new WeakMap<File, Promise<MediaDetails>>();

export function detailsOf(file: File): Promise<MediaDetails> {
  let details = videoDetails.get(file);
  if (!details) {
    details = probeVideo(file);
    videoDetails.set(file, details);
    details.catch(() => videoDetails.delete(file));
  }
  return details;
}

export const videos = new JobList<VideoResult, VideoOptions, VideoExtra>(
  'video',
  videoDefaults,
  async (job, options, call, range) => convertVideo(job.file, await detailsOf(job.file), options, range, call),
  () => ({ start: 0, end: 0 }),
);

export const clips = new JobList<ImageResult, AnimationOptions & { clipFps: number }, Range>(
  'clips',
  { ...animationDefaults, clipFps: 15, resize: { ...animationDefaults.resize, mode: 'fit', width: 480, height: 480 } },
  (job, options, call, range) => videoToAnimation(job.file, range, options.clipFps, options, call),
  () => ({ start: 0, end: 0 }),
);
