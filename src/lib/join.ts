/** Puts recordings one after the other. */
import { audioPool, convertAudio, readable } from './audio';
import { audioDefaults, audioExtension, type AudioFormat } from './audio-options';
import { onCard } from './encoder-watch';
import { loadVideoMedia } from './media';
import { mobile } from './memory';
import { CodedError } from './rpc';
import { scratch } from './scratch';
import type { VideoCall } from './video';
import type { VideoFormat } from './video-options';

export interface Joined {
  blob: Blob;
  extension: string;
}

export async function joinAudio(files: File[], format: AudioFormat, gap: number, call: VideoCall): Promise<Joined> {
  const sources = [];
  for (const file of files) sources.push(await readable(file, { signal: call.signal, onLoading: call.onLoading }));
  // Nothing gets worse than it was, and the first file does not decide for all.
  const rate = Math.max(...sources.map(({ details }) => details.rate));
  const channels = Math.max(...sources.map(({ details }) => details.channels)) > 1 ? 2 : 1;
  const parts: Blob[] = [];
  let size = 0;
  for (const [i, { file }] of sources.entries()) {
    const options = { ...audioDefaults, format: 'wav' as const, depth: 'f32' as const, rate, channels };
    const { blob } = await audioPool.call('convert', [file, file.name, options, { start: 0, end: 0 }, 0, ''], {
      signal: call.signal,
      onProgress: (value) => call.onProgress?.(((i + value) / files.length) * 0.6),
    });
    const samples = await samplesOf(blob);
    const silence = i && gap ? new Blob([new Uint8Array(Math.round(gap * rate) * channels * 4)]) : undefined;
    for (const part of silence ? [silence, samples] : [samples]) {
      parts.push(part);
      size += part.size;
    }
  }
  if (size > 0xffffff00) throw new CodedError('tooLong');
  const whole = new File([wavHeader(size, rate, channels), ...parts], 'joined.wav');
  const made = await convertAudio(whole, { ...audioDefaults, format, bitrate: 256, depth: format === 'wav' ? 's16' : 's24' }, { start: 0, end: 0 }, { ...call, onProgress: (value) => call.onProgress?.(0.6 + value * 0.4) });
  return { blob: made.blob, extension: audioExtension(format) };
}

/** The part of a WAV file after its headers. */
async function samplesOf(wav: Blob): Promise<Blob> {
  const view = new DataView(await wav.slice(0, 65536).arrayBuffer());
  for (let at = 12; at + 8 <= view.byteLength; at += 8 + view.getUint32(at + 4, true) + (view.getUint32(at + 4, true) & 1)) {
    if (view.getUint32(at) === 0x64617461) return wav.slice(at + 8, at + 8 + view.getUint32(at + 4, true));
  }
  throw new CodedError('decode');
}

function wavHeader(size: number, rate: number, channels: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(44);
  const view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode('RIFF\0\0\0\0WAVEfmt '));
  view.setUint32(4, 36 + size, true);
  view.setUint32(16, 16, true);
  // Samples are floating-point numbers of 4 bytes.
  view.setUint16(20, 3, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * channels * 4, true);
  view.setUint16(32, channels * 4, true);
  view.setUint16(34, 32, true);
  bytes.set(new TextEncoder().encode('data'), 36);
  view.setUint32(40, size, true);
  return bytes;
}

/** The first video sets the size. The others are fitted into it, with black bars where they do not match. */
export async function joinVideo(files: File[], format: Exclude<VideoFormat, 'webm'>, quality: number, call: VideoCall): Promise<Joined> {
  const media = await loadVideoMedia();
  const open = (file: Blob) => new media.Input({ formats: media.ALL_FORMATS, source: new media.BlobSource(file) });
  using first = open(files[0]!);
  const track = await first.getPrimaryVideoTrack();
  if (!track) throw new CodedError('noStream');
  const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);
  const [width, height] = [even(await track.getDisplayWidth()), even(await track.getDisplayHeight())];
  const { averagePacketRate } = await track.computePacketStats(100);
  const frameRate = Math.min(60, Math.round(averagePacketRate * 1000) / 1000 || 30);
  const wanted = new media.Quality({ quantizer: Math.round(41 - quality * 0.23), bitrate: Math.round(width * height * frameRate * 0.02 * Math.exp((quality / 100) * 2.4)) });
  const hardwareAcceleration = (await onCard(() => media.canEncodeVideo('avc', { width, height, quality: wanted, hardwareAcceleration: 'prefer-hardware' }))) ? 'prefer-hardware' : 'no-preference';

  // Every file becomes one with the same format first. Those then fit together without encoding again.
  const pieces: { file: Blob; remove?: () => unknown }[] = [];
  const total = files.reduce((sum, file) => sum + file.size, 0);
  try {
    let done = 0;
    for (const file of files) {
      const disk = file.size > (mobile ? 16e6 : 128e6) ? await scratch(file.size * 2) : undefined;
      const target = disk ? new media.StreamTarget(disk.writable, { chunked: true }) : new media.BufferTarget();
      using input = open(file);
      const conversion = await media.Conversion.init({
        input,
        output: new media.Output({ format: new media.MkvOutputFormat(), target }),
        tracks: 'primary',
        video: { width, height, fit: 'contain', frameRate, codec: 'avc', quality: wanted, hardwareAcceleration, forceTranscode: true, allowTransformationMetadata: false },
        audio: { codec: 'aac', quality: new media.Quality({ bitrate: 192000 }), sampleRate: 48000, numberOfChannels: 2, forceTranscode: true },
        tags: {},
        showWarnings: false,
      });
      const lost = conversion.discardedTracks.some(({ reason }) => reason !== 'discarded_by_user');
      if (!conversion.isValid || lost || !(await input.getPrimaryVideoTrack())) throw new CodedError('joinUnsupported');
      const share = file.size / total;
      conversion.onProgress = (value) => call.onProgress?.((done + value * share) * 0.95);
      const abort = () => void conversion.cancel();
      call.signal?.addEventListener('abort', abort, { once: true });
      try {
        await conversion.execute();
      } catch (error) {
        call.signal?.throwIfAborted();
        throw new CodedError('joinUnsupported', String(error));
      } finally {
        call.signal?.removeEventListener('abort', abort);
      }
      call.signal?.throwIfAborted();
      pieces.push({ file: target instanceof media.BufferTarget ? new Blob([target.buffer!]) : await disk!.file(), remove: disk && (() => disk.remove().catch(() => {})) });
      done += share;
    }

    const expected = pieces.reduce((sum, { file }) => sum + file.size, 0);
    const disk = expected > (mobile ? 32e6 : 256e6) ? await scratch(expected) : undefined;
    const target = disk ? new media.StreamTarget(disk.writable, { chunked: true }) : new media.BufferTarget();
    const container = { mp4: () => new media.Mp4OutputFormat({ fastStart: disk ? false : 'in-memory' }), mov: () => new media.MovOutputFormat({ fastStart: disk ? false : 'in-memory' }), mkv: () => new media.MkvOutputFormat() }[format]();
    const output = new media.Output({ format: container, target });
    const video = new media.EncodedVideoPacketSource('avc');
    output.addVideoTrack(video);
    const inputs = pieces.map(({ file }) => open(file));
    try {
      const sounds = await Promise.all(inputs.map((input) => input.getPrimaryAudioTrack()));
      const audio = sounds.some(Boolean) ? new media.EncodedAudioPacketSource('aac') : undefined;
      if (audio) output.addAudioTrack(audio);
      await output.start();
      let from = 0;
      let audioEnd = 0;
      for (const [i, input] of inputs.entries()) {
        const picture = (await input.getPrimaryVideoTrack())!;
        const sound = sounds[i];
        const length = await input.computeDuration();
        const pictureConfig = { decoderConfig: (await picture.getDecoderConfig()) ?? undefined };
        const soundConfig = { decoderConfig: (await sound?.getDecoderConfig()) ?? undefined };
        const [frames, samples] = [new media.EncodedPacketSink(picture).packets(), sound && new media.EncodedPacketSink(sound).packets()];
        // Both streams move on together, because the file stores them side by side.
        let [frame, sample] = [await frames.next(), await samples?.next()];
        while (!frame.done || (sample && !sample.done)) {
          if (!frame.done && (!sample || sample.done || frame.value.timestamp <= sample.value.timestamp)) {
            await video.add(frame.value.clone({ timestamp: from + Math.max(0, frame.value.timestamp) }), pictureConfig);
            frame = await frames.next();
          } else if (sample && !sample.done) {
            const { value } = sample;
            const timestamp = from + value.timestamp;
            // Packets may not go back in time, which rounding at the joint could cause.
            if (timestamp >= audioEnd - 0.001) {
              await audio!.add(value.clone({ timestamp: Math.max(timestamp, audioEnd) }), soundConfig);
              audioEnd = Math.max(timestamp, audioEnd) + value.duration;
            }
            sample = await samples!.next();
          }
        }
        from += length;
        call.onProgress?.(0.95 + ((i + 1) / inputs.length) * 0.05);
      }
      await output.finalize();
    } finally {
      for (const input of inputs) input[Symbol.dispose]();
    }
    const type = { mp4: 'video/mp4', mov: 'video/quicktime', mkv: 'video/x-matroska' }[format];
    return { blob: target instanceof media.BufferTarget ? new Blob([target.buffer!], { type }) : (await disk!.file()).slice(0, undefined, type), extension: format };
  } finally {
    for (const { remove } of pieces) remove?.();
  }
}
