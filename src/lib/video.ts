import type { Range } from './audio-options';
import type { MediaDetails } from './ffmpeg';
import { CodedError } from './rpc';
import { videoHeights, videoMime, type VideoOptions, type VideoResult } from './video-options';

export interface VideoCall {
  signal?: AbortSignal;
  onProgress?: (value: number) => void;
  onLoading?: (loading: boolean) => void;
}

export async function probeVideo(file: File, signal?: AbortSignal): Promise<MediaDetails> {
  try {
    const { ALL_FORMATS, BlobSource, Input } = await import('mediabunny');
    using input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
    const video = await input.getPrimaryVideoTrack();
    const audio = await input.getPrimaryAudioTrack();
    if (video) {
      const stats = await video.computePacketStats(100);
      return {
        duration: await input.computeDuration(),
        width: await video.getDisplayWidth(),
        height: await video.getDisplayHeight(),
        fps: Math.round(stats.averagePacketRate * 100) / 100,
        video: (await video.getCodec()) ?? undefined,
        audio: audio ? ((await audio.getCodec()) ?? 'unknown') : undefined,
      };
    }
  } catch {
    // Older containers are left to ffmpeg.
  }
  const { probeWithFfmpeg } = await import('./ffmpeg');
  const details = await probeWithFfmpeg(file, file.name, signal);
  if (!details.width) throw new CodedError('noStream');
  return details;
}

interface Plan {
  width: number;
  height: number;
  fps: number;
  duration: number;
  /** Bits per second. */
  videoBitrate: number;
  audioBitrate: number;
}

const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);

function plan(size: number, details: MediaDetails, options: VideoOptions, range: Range): Plan {
  const [sourceWidth, sourceHeight] = options.rotate % 180 ? [details.height, details.width] : [details.width, details.height];
  const duration = Math.max(0.1, (range.end ? Math.min(range.end, details.duration) : details.duration) - range.start);
  const fps = options.fps ? Math.min(options.fps, details.fps || options.fps) : details.fps || 30;
  const sized = (limit: number) => {
    // "720p" describes the short side, so portrait video is not squashed.
    const scale = limit ? Math.min(1, limit / Math.min(sourceWidth, sourceHeight)) : 1;
    return { width: even(sourceWidth * scale), height: even(sourceHeight * scale) };
  };
  let frame = sized(options.height);
  let audioBitrate = options.audio === 'keep' && details.audio ? options.audioBitrate * 1000 : 0;
  let videoBitrate = 0;
  if (options.mode === 'size') {
    // Containers and rate control need a little room.
    const room = (options.target * 1e6 * 8 * 0.97) / duration;
    // Far more bits than the original has would only repeat its flaws.
    const total = Math.min(room, ((size * 8) / (details.duration || duration)) * 1.5);
    audioBitrate = Math.min(audioBitrate, Math.max(24000, Math.floor(total * 0.2)));
    videoBitrate = Math.max(20000, Math.floor(total - audioBitrate));
    if (options.mayShrink && total === room) {
      // Below this many bits per pixel, fewer pixels look better.
      const enough = ({ width, height }: { width: number; height: number }) => videoBitrate / (width * height * fps) >= 0.035;
      for (const limit of videoHeights) {
        if (enough(frame)) break;
        if (!options.height || limit < options.height) frame = sized(limit);
      }
    }
  } else {
    videoBitrate = Math.round(frame.width * frame.height * fps * 0.02 * Math.exp((options.quality / 100) * 2.4));
  }
  return { ...frame, fps, duration, videoBitrate, audioBitrate };
}

export async function convertVideo(file: File, details: MediaDetails, options: VideoOptions, range: Range, call: VideoCall = {}): Promise<VideoResult> {
  const planned = plan(file.size, details, options, range);
  const target = options.target * 1e6;
  if (options.mode === 'copy') {
    const blob = await withFfmpeg(file, details, options, range, planned, call);
    return { blob, format: options.format, width: details.width, height: details.height, fits: true };
  }
  const run = options.engine === 'fast' ? withBrowser : withFfmpeg;
  let blob = await run(file, details, options, range, planned, call);
  if (options.mode === 'size') {
    for (let tries = 0; blob.size > target && tries < 3; tries++) {
      planned.videoBitrate = Math.max(10000, Math.floor(planned.videoBitrate * (target / blob.size) * 0.95));
      blob = await run(file, details, options, range, planned, call);
    }
  }
  return { blob, format: options.format, width: planned.width, height: planned.height, fits: options.mode !== 'size' || blob.size <= target };
}

async function withFfmpeg(file: File, details: MediaDetails, options: VideoOptions, range: Range, planned: Plan, call: VideoCall): Promise<Blob> {
  const { runFfmpeg } = await import('./ffmpeg');
  const output = `out.${options.format}`;
  const input = [...(range.start ? ['-ss', String(range.start)] : []), '-i', 'INPUT', '-t', planned.duration.toFixed(3)];
  const metadata = options.keepMetadata ? [] : ['-map_metadata', '-1'];
  const container = options.format === 'mp4' || options.format === 'mov' ? ['-movflags', '+faststart'] : [];
  const sound = options.audio === 'remove' ? ['-an'] : [];
  let passes: string[][];

  if (options.mode === 'copy') {
    passes = [[...input, '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy', ...sound, ...metadata, ...container, output]];
  } else {
    const filters = [];
    if (options.rotate) filters.push({ 90: 'transpose=1', 180: 'hflip,vflip', 270: 'transpose=2' }[options.rotate]);
    if (options.fps && planned.fps < (details.fps || Infinity)) filters.push(`fps=${planned.fps}`);
    filters.push(`scale=${planned.width}:${planned.height}:flags=bicubic`, 'setsar=1', 'format=yuv420p');
    const webm = options.format === 'webm';
    const pick = <T>(fast: T, balanced: T, small: T) => ({ fast, balanced, small })[options.effort];
    const codec = webm
      ? ['-c:v', 'libvpx-vp9', '-row-mt', '1', '-deadline', 'good', '-cpu-used', pick('6', '5', '3')]
      : ['-c:v', 'libx264', '-preset', pick('superfast', 'veryfast', 'medium')];
    const audio = sound.length ? sound : ['-c:a', webm ? 'libopus' : 'aac', '-b:a', String(planned.audioBitrate || 128000), '-ac', '2'];
    const video = [...input, '-map', '0:v:0', '-vf', filters.join(','), ...codec];
    if (options.mode === 'size') {
      const rate = ['-b:v', String(planned.videoBitrate)];
      passes = [
        [...video, ...rate, '-pass', '1', '-an', '-f', 'null', '-'],
        [...video, '-map', '0:a:0?', ...rate, '-pass', '2', ...audio, ...metadata, ...container, output],
      ];
    } else {
      const crf = webm ? 55 - options.quality * 0.32 : 40 - options.quality * 0.23;
      const quality = ['-crf', String(Math.round(crf)), ...(webm ? ['-b:v', '0'] : [])];
      passes = [[...video, '-map', '0:a:0?', ...quality, ...audio, ...metadata, ...container, output]];
    }
  }
  // The encoder looks ahead at many frames, and the finished file is copied once.
  const frames = { fast: 15, balanced: 25, small: 55 }[options.effort];
  const memory =
    options.mode === 'copy'
      ? 100e6 + file.size * 2
      : 150e6 + details.width * details.height * 15 + planned.width * planned.height * 2.2 * frames + ((planned.videoBitrate + planned.audioBitrate) / 8) * planned.duration * 2;
  const { blob } = await runFfmpeg({
    ...call,
    memory,
    input: file,
    name: file.name,
    passes,
    output,
    type: videoMime[options.format],
    duration: planned.duration,
  });
  return blob;
}

async function withBrowser(file: File, _: MediaDetails, options: VideoOptions, range: Range, planned: Plan, call: VideoCall): Promise<Blob> {
  const media = await import('mediabunny');
  const { ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Output } = media;
  const format = { mp4: media.Mp4OutputFormat, mov: media.MovOutputFormat, webm: media.WebMOutputFormat, mkv: media.MkvOutputFormat }[options.format];
  using input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  const target = new BufferTarget();
  const webm = options.format === 'webm';
  const codec = webm ? 'vp9' : 'avc';
  const { width, height, videoBitrate: bitrate } = planned;
  const onCard = await media.canEncodeVideo(codec, { width, height, bitrate, hardwareAcceleration: 'prefer-hardware' });
  // Browsers only write AAC at these rates.
  const aac = [96000, 128000, 160000, 192000];
  const sound = planned.audioBitrate || 128000;
  const conversion = await Conversion.init({
    input,
    output: new Output({ format: new format(), target }),
    tracks: 'primary',
    video: {
      width,
      height,
      fit: 'fill',
      rotate: options.rotate,
      frameRate: options.fps ? planned.fps : undefined,
      codec,
      bitrate,
      hardwareAcceleration: onCard ? 'prefer-hardware' : 'no-preference',
      forceTranscode: true,
    },
    audio: options.audio === 'remove' ? { discard: true } : { codec: webm ? 'opus' : 'aac', bitrate: webm ? sound : (aac.find((rate) => rate >= sound) ?? 192000), forceTranscode: true },
    trim: { start: range.start || undefined, end: range.end || undefined },
    tags: options.keepMetadata ? undefined : {},
    showWarnings: false,
  });
  const lostTrack = conversion.discardedTracks.some(({ reason }) => reason !== 'discarded_by_user');
  if (!conversion.isValid || lostTrack) throw new CodedError('fastUnsupported');
  conversion.onProgress = (value) => call.onProgress?.(value);
  const abort = () => void conversion.cancel();
  call.signal?.addEventListener('abort', abort, { once: true });
  try {
    await conversion.execute();
  } catch (error) {
    call.signal?.throwIfAborted();
    throw new CodedError('fastUnsupported', String(error));
  } finally {
    call.signal?.removeEventListener('abort', abort);
  }
  return new Blob([target.buffer!], { type: videoMime[options.format] });
}

