import type { MediaDetails } from './ffmpeg';
import { card, onCard } from './encoder-watch';
import { loadVideoMedia } from './media';
import { mobile, trackWork } from './memory';
import { CodedError } from './rpc';
import { scratch } from './scratch';
import { videoHeights, videoMime, type VideoExtra, type VideoOptions, type VideoResult } from './video-options';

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
  /** Aims for the bit rate instead of an even quality. */
  average: boolean;
}

const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);

function plan(size: number, details: MediaDetails, options: VideoOptions, range: VideoExtra): Plan {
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
  return { ...frame, fps, duration, videoBitrate, audioBitrate, average: options.mode === 'size' };
}

export async function convertVideo(file: File, details: MediaDetails, options: VideoOptions, range: VideoExtra, call: VideoCall = {}): Promise<VideoResult> {
  const planned = plan(file.size, details, options, range);
  const target = options.target * 1e6;
  if (options.mode === 'copy') {
    const blob = (await remux(file, options, range, call)) ?? (await withFfmpeg(file, details, options, range, planned, call));
    return { blob, format: options.format, width: details.width, height: details.height, fits: true };
  }
  const encode = async (run: typeof withFfmpeg) => {
    let blob = await run(file, details, options, range, planned, call);
    if (options.mode === 'size') {
      for (let tries = 0; blob.size > target && tries < 3; tries++) {
        planned.videoBitrate = Math.max(10000, Math.floor(planned.videoBitrate * (target / blob.size) * 0.95));
        blob = await run(file, details, options, range, planned, call);
      }
    }
    return blob;
  };
  let blob: Blob | undefined;
  // Only the browser can draw into the frames.
  const drawn = !!range.subtitles;
  if (drawn || options.engine === 'fast' || (options.engine === 'auto' && (await prefersBrowser(options, planned)))) {
    const quickly = async (run: typeof withBrowser) => {
      // Graphics cards spend far too much on grain. Newer formats than H.264 do need more room here.
      const newer = details.video !== 'avc' && details.video !== 'h264';
      const original = file.size * Math.min(1, planned.duration / details.duration) * (newer ? 1.5 : 1);
      const limit = () => {
        planned.average = true;
        planned.videoBitrate = Math.max(20000, Math.floor((original * 0.9 * 8) / planned.duration - planned.audioBitrate));
      };
      // A look at a few places saves encoding a long video twice. Close calls still get a full try.
      if (!planned.average && planned.duration > (run === withBrowser ? 20 : 45) && (await predict(run, file, details, options, range, planned, call)) > original * 1.2) limit();
      const made = await encode(run);
      if (planned.average || made.size <= original) return made;
      limit();
      return encode(run);
    };
    const withFallback = async (run: typeof withBrowser) => {
      const before = { ...planned };
      const failedBefore = card.failed;
      try {
        return await quickly(run);
      } catch (error) {
        if (failedBefore || !card.failed || call.signal?.aborted) throw error;
        // The browser's encoder on the processor is still faster than ffmpeg.
        Object.assign(planned, before);
        return await quickly(run);
      }
    };
    try {
      try {
        blob = await withFallback(withBrowser);
      } catch (error) {
        // Old formats are read by ffmpeg, which is the smaller part of the work.
        if (!(crossOriginIsolated && error instanceof CodedError && error.code === 'fastUnsupported')) throw error;
        blob = await withFallback(withDecoder);
      }
    } catch (error) {
      // Not every graphics card writes every video, and only ffmpeg always does.
      if (drawn && error instanceof CodedError && error.code === 'fastUnsupported') throw new CodedError('burnUnsupported', error.message);
      if (drawn || options.engine === 'fast' || !(error instanceof CodedError && error.code === 'fastUnsupported')) throw error;
    }
  }
  blob ??= await encode(withFfmpeg);
  return { blob, format: options.format, width: planned.width, height: planned.height, fits: options.mode !== 'size' || blob.size <= target };
}

/** The size a video would get, judged by three short pieces of it. */
async function predict(run: typeof withBrowser, file: File, details: MediaDetails, options: VideoOptions, range: VideoExtra, planned: Plan, call: VideoCall): Promise<number> {
  const length = 1.5;
  const pieces = await Promise.all(
    [0.2, 0.5, 0.8].map((at) => {
      const start = range.start + at * planned.duration;
      const piece = { ...range, start, end: start + length };
      return run(file, details, { ...options, audio: 'remove' }, piece, { ...planned, duration: length }, { signal: call.signal });
    }),
  );
  const perSecond = pieces.reduce((sum, { size }) => sum + size, 0) / (pieces.length * length);
  return (perSecond + planned.audioBitrate / 8) * planned.duration;
}

/** Whether the browser's encoder is worth its slightly bigger or rougher files. */
async function prefersBrowser(options: VideoOptions, { width, height, fps, duration, videoBitrate: bitrate }: Plan): Promise<boolean> {
  if (typeof VideoEncoder === 'undefined') return false;
  const webm = options.format === 'webm';
  // Browsers write VP9 several times bigger, so that only makes sense where ffmpeg has a single core.
  if (webm && !mobile) return false;
  // Few bits per pixel need the better encoder, except where it would take forever.
  if (options.mode === 'size' && !mobile && bitrate / (width * height * fps) < 0.05) return false;
  const pixels = width * height * fps * duration * (options.mode === 'size' ? 2 : 1) * (options.effort === 'small' ? 3 : 1);
  const perSecond = crossOriginIsolated && !mobile ? (navigator.hardwareConcurrency || 4) * 13e6 : 15e6;
  if (pixels / perSecond < 15) return false;
  const { canEncodeVideo, Quality } = await import('mediabunny');
  return canEncodeVideo(webm ? 'vp9' : 'avc', {
    width,
    height,
    quality: new Quality({ bitrate }),
    hardwareAcceleration: 'no-preference',
  });
}

const turning = ({ rotate }: VideoOptions) => (rotate ? [{ 90: 'transpose=1', 180: 'hflip,vflip', 270: 'transpose=2' }[rotate]] : []);

async function withFfmpeg(file: File, details: MediaDetails, options: VideoOptions, range: VideoExtra, planned: Plan, call: VideoCall): Promise<Blob> {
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
    const filters = [...turning(options), `scale=${planned.width}:${planned.height}:flags=bicubic`, 'setsar=1', 'format=yuv420p'];
    if (options.fps && planned.fps < (details.fps || Infinity)) filters.unshift(`fps=${planned.fps}`);
    const webm = options.format === 'webm';
    const pick = <T>(fast: T, balanced: T, small: T) => ({ fast, balanced, small })[options.effort];
    const codec = webm
      ? ['-c:v', 'libvpx-vp9', '-row-mt', '1', '-deadline', pick('realtime', 'good', 'good'), '-cpu-used', pick('6', '5', '3')]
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

type Media = typeof import('mediabunny');

/** Longer results go to disk, because everything else would sit in memory twice. */
const inMemory = mobile ? 32e6 : 256e6;

async function outputFor(media: Media, options: VideoOptions, expected: number) {
  const { BufferTarget, StreamTarget } = media;
  const disk = expected > inMemory ? await scratch(expected) : undefined;
  const target = disk ? new StreamTarget(disk.writable, { chunked: true }) : new BufferTarget();
  // Videos start playing sooner while loading when their index comes first.
  const index = { fastStart: disk ? 'reserve' : 'in-memory' } as const;
  const format = {
    mp4: () => new media.Mp4OutputFormat(index),
    mov: () => new media.MovOutputFormat(index),
    webm: () => new media.WebMOutputFormat(),
    mkv: () => new media.MkvOutputFormat(),
  }[options.format]();
  const type = videoMime[options.format];
  return {
    output: new media.Output({ format, target }),
    remove: () => disk?.remove().catch(() => {}),
    async blob() {
      return target instanceof BufferTarget ? new Blob([target.buffer!], { type }) : (await disk!.file()).slice(0, undefined, type);
    },
  };
}

const parallel = mobile ? 1 : 2;
let running = 0;
const queue: (() => void)[] = [];

/** Graphics cards only take a few videos at once. */
async function turn<T>(work: () => Promise<T>): Promise<T> {
  if (running >= parallel) await new Promise<void>((resolve) => queue.push(resolve));
  else running++;
  const finished = trackWork();
  try {
    return await work();
  } finally {
    finished();
    const next = queue.shift();
    if (next) next();
    else running--;
  }
}

async function execute(conversion: import('mediabunny').Conversion, call: VideoCall) {
  conversion.onProgress = (value) => call.onProgress?.(value);
  const abort = () => void conversion.cancel();
  call.signal?.addEventListener('abort', abort, { once: true });
  try {
    await conversion.execute();
  } finally {
    call.signal?.removeEventListener('abort', abort);
  }
  call.signal?.throwIfAborted();
}

/** Moves the streams into another container, or returns nothing when that takes ffmpeg. */
async function remux(file: File, options: VideoOptions, range: VideoExtra, call: VideoCall): Promise<Blob | undefined> {
  // Only ffmpeg cuts between key frames without encoding.
  if (range.start) return undefined;
  const media = await import('mediabunny');
  const out = await outputFor(media, options, file.size);
  try {
    using input = new media.Input({ formats: media.ALL_FORMATS, source: new media.BlobSource(file) });
    const [video, sound] = [await input.getPrimaryVideoTrack(), await input.getPrimaryAudioTrack()];
    const videoCodec = await video?.getCodec();
    const audioCodec = await sound?.getCodec();
    const { format } = out.output;
    const keepsSound = sound && options.audio !== 'remove';
    const fits = videoCodec && format.getSupportedVideoCodecs().includes(videoCodec) && (!keepsSound || (audioCodec && format.getSupportedAudioCodecs().includes(audioCodec)));
    if (!fits) return void out.remove();
    const conversion = await media.Conversion.init({
      input,
      output: out.output,
      tracks: 'primary',
      audio: options.audio === 'remove' ? { discard: true } : undefined,
      trim: { end: range.end || undefined },
      tags: options.keepMetadata ? undefined : {},
      showWarnings: false,
    });
    if (!conversion.isValid) return void out.remove();
    await execute(conversion, call);
    return await out.blob();
  } catch {
    out.remove();
    call.signal?.throwIfAborted();
    return undefined;
  }
}

async function withBrowser(file: File, _: MediaDetails, options: VideoOptions, range: VideoExtra, planned: Plan, call: VideoCall): Promise<Blob> {
  return turn(() => encodeInBrowser(file, options, range, planned, call));
}

/** The browser's encoder, on the graphics card when there is one that can do it. */
async function encodingFor(media: Media, options: VideoOptions, { width, height, videoBitrate: bitrate, average }: Plan) {
  const webm = options.format === 'webm';
  const codec = webm ? 'vp9' : 'avc';
  // A fixed quality spends bits where the picture needs them. Cards without it get an average rate.
  const steady = new media.Quality({ quantizer: Math.round(webm ? 58 - options.quality * 0.3 : 41 - options.quality * 0.23), bitrate });
  const quality = average ? new media.Quality({ bitrate }) : steady;
  const works = await onCard(() => media.canEncodeVideo(codec, { width, height, quality, hardwareAcceleration: 'prefer-hardware' }));
  const hardwareAcceleration = works ? 'prefer-hardware' : 'no-preference';
  return { codec, quality, hardwareAcceleration } as const;
}

async function encodeInBrowser(file: File, options: VideoOptions, range: VideoExtra, planned: Plan, call: VideoCall): Promise<Blob> {
  call.signal?.throwIfAborted();
  call.onProgress?.(0);
  const media = await loadVideoMedia();
  const { width, height } = planned;
  const webm = options.format === 'webm';
  const encoding = await encodingFor(media, options, planned);
  // Browsers only write AAC at these rates.
  const aac = [96000, 128000, 160000, 192000];
  const sound = planned.audioBitrate || 128000;
  const process = range.subtitles ? (await import('./burn')).subtitleDrawer(range.subtitles, width, height, range.start) : undefined;
  const out = await outputFor(media, options, ((planned.videoBitrate + sound) / 8) * planned.duration);
  try {
    using input = new media.Input({ formats: media.ALL_FORMATS, source: new media.BlobSource(file) });
    const conversion = await media.Conversion.init({
      input,
      output: out.output,
      tracks: 'primary',
      video: { width, height, fit: 'fill', rotate: options.rotate, frameRate: options.fps ? planned.fps : undefined, ...encoding, forceTranscode: true, process },
      audio:
        options.audio === 'remove'
          ? { discard: true }
          : { codec: webm ? 'opus' : 'aac', quality: new media.Quality({ bitrate: webm ? sound : (aac.find((rate) => rate >= sound) ?? 192000) }), forceTranscode: true },
      trim: { start: range.start || undefined, end: range.end || undefined },
      tags: options.keepMetadata ? undefined : {},
      showWarnings: false,
    });
    const lostTrack = conversion.discardedTracks.some(({ reason }) => reason !== 'discarded_by_user');
    if (!conversion.isValid || lostTrack) throw new CodedError('fastUnsupported');
    await execute(conversion, call);
    return await out.blob();
  } catch (error) {
    out.remove();
    call.signal?.throwIfAborted();
    throw error instanceof CodedError ? error : new CodedError('fastUnsupported', String(error));
  }
}

/** Lets ffmpeg read the video and the browser write it. */
async function withDecoder(file: File, details: MediaDetails, options: VideoOptions, range: VideoExtra, planned: Plan, call: VideoCall): Promise<Blob> {
  return turn(async () => {
    call.signal?.throwIfAborted();
    call.onProgress?.(0);
    const [media, { decodeWithFfmpeg }] = await Promise.all([loadVideoMedia(), import('./ffmpeg')]);
    const { width, height, fps, duration } = planned;
    const webm = options.format === 'webm';
    const encoding = await encodingFor(media, options, planned);
    if (!(await media.canEncodeVideo(encoding.codec, { width, height, ...encoding }))) throw new CodedError('fastUnsupported');
    const process = range.subtitles ? (await import('./burn')).subtitleDrawer(range.subtitles, width, height, range.start) : undefined;
    const hasSound = options.audio !== 'remove' && !!details.audio;
    const bitrate = planned.audioBitrate || 128000;
    const out = await outputFor(media, options, ((planned.videoBitrate + (hasSound ? bitrate : 0)) / 8) * duration);
    const frames = Math.ceil(duration * fps) + 2;
    const pictures = new media.VideoSampleSource(encoding);
    out.output.addVideoTrack(pictures, { frameRate: fps, maximumPacketCount: frames });

    /** Adds the sound up to a time, since players want both close together. */
    let addSound = async (_until: number) => {};
    let input: InstanceType<Media['Input']> | undefined;
    const openSound = async (blob: Blob) => {
      input = new media.Input({ formats: media.ALL_FORMATS, source: new media.BlobSource(blob) });
      const track = await input.getPrimaryAudioTrack();
      const codec = await track?.getCodec();
      if (!track || !codec) return;
      const source = new media.EncodedAudioPacketSource(codec);
      out.output.addAudioTrack(source, { maximumPacketCount: (await track.computePacketStats()).packetCount });
      if (options.keepMetadata) out.output.setMetadataTags(await input.getMetadataTags());
      const decoderConfig = (await track.getDecoderConfig()) ?? undefined;
      const packets = new media.EncodedPacketSink(track).packets();
      let next = await packets.next();
      addSound = async (until) => {
        for (; !next.done && next.value.timestamp <= until; next = await packets.next()) await source.add(next.value, { decoderConfig });
      };
    };

    const span = [...(range.start ? ['-ss', String(range.start)] : []), '-i', 'INPUT', '-t', duration.toFixed(3)];
    const soundFile = webm ? 'sound.webm' : 'sound.mp4';
    const filters = [`fps=${fps}:start_time=0`, ...turning(options), `scale=${width}:${height}:flags=bicubic`, 'format=yuv420p'];
    // Old files do not say how they store colors, but it goes by their size.
    const matrix = Math.min(details.width, details.height) >= 720 ? 'bt709' : 'smpte170m';
    const colorSpace = { primaries: matrix, transfer: matrix, matrix, fullRange: false } as const;
    try {
      await decodeWithFfmpeg({
        input: file,
        name: file.name,
        sound: hasSound ? { args: [...span, '-map', '0:a:0', '-c:a', webm ? 'libopus' : 'aac', '-b:a', String(bitrate), '-ac', '2', soundFile], output: soundFile } : undefined,
        video: [...span, '-map', '0:v:0', '-an', '-sn', '-vf', filters.join(','), '-f', 'rawvideo', 'FRAMES'],
        size: width * height * 1.5,
        memory: 200e6 + details.width * details.height * 30 + width * height * 40 + ((hasSound ? bitrate : 0) / 8) * duration * 2,
        signal: call.signal,
        onLoading: call.onLoading,
        onSound: openSound,
        async onFrame(data, index) {
          if (!index) await out.output.start();
          const at = { timestamp: index / fps, duration: 1 / fps };
          await addSound(at.timestamp + 0.5);
          using sample = new media.VideoSample(data, {
            ...at,
            format: 'I420',
            codedWidth: width,
            codedHeight: height,
            colorSpace,
          });
          const drawn = process?.(sample) ?? sample;
          if (drawn === sample) await pictures.add(sample);
          else {
            using changed = new media.VideoSample(drawn as OffscreenCanvas, at);
            await pictures.add(changed);
          }
          call.onProgress?.(Math.min(1, index / frames));
        },
      });
      await addSound(Infinity);
      await out.output.finalize();
      return await out.blob();
    } catch (error) {
      await out.output.cancel().catch(() => {});
      out.remove();
      call.signal?.throwIfAborted();
      throw error instanceof CodedError && error.code === 'tooLarge' ? error : new CodedError('fastUnsupported', String(error));
    } finally {
      input?.dispose();
    }
  });
}
