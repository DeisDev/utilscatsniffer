import type { AudioWorker } from '../workers/audio.worker';
import { audioExtension, audioMime, lossyAudio, maxBitrate, type AudioDetails, type AudioOptions, type AudioResult, type Range } from './audio-options';
import { loadMedia } from './media';
import { CodedError, cores, Pool, type CallOptions } from './rpc';

export const audioPool = new Pool<AudioWorker>(
  () => new Worker(new URL('../workers/audio.worker.ts', import.meta.url), { type: 'module' }),
  typeof navigator === 'undefined' ? 1 : cores(),
);

export interface AudioCall extends Pick<CallOptions, 'signal' | 'onProgress'> {
  onLoading?: (loading: boolean) => void;
}

/** WAV copies of files only ffmpeg can read. */
const decoded = new WeakMap<Blob, Promise<File>>();

/** The file itself, or a WAV copy when the Rust decoder does not know it. */
export async function readable(file: File, call: AudioCall = {}): Promise<{ file: File; details: AudioDetails }> {
  try {
    return { file, details: await audioPool.call('probe', [file, file.name], { signal: call.signal }) };
  } catch (error) {
    if (!(error instanceof CodedError)) throw error;
  }
  let copy = decoded.get(file);
  if (!copy) {
    copy = import('./ffmpeg').then(async ({ runFfmpeg }) => {
      const { blob } = await runFfmpeg({
        ...call,
        onProgress: undefined,
        input: file,
        name: file.name,
        passes: [['-i', 'INPUT', '-vn', '-map', '0:a:0', '-c:a', 'pcm_f32le', '-rf64', 'auto', 'out.wav']],
        output: 'out.wav',
        type: 'audio/wav',
      });
      return new File([blob], 'decoded.wav');
    });
    decoded.set(file, copy);
    copy.catch(() => decoded.delete(file));
  }
  const wav = await copy;
  return { file: wav, details: await audioPool.call('probe', [wav, wav.name], { signal: call.signal }) };
}

const withFfmpeg: Partial<Record<AudioOptions['format'], (bitrate: number, options: AudioOptions) => string[]>> = {
  m4a: (bitrate) => ['-c:a', 'aac', '-b:a', `${bitrate}k`, '-movflags', '+faststart'],
  alac: (_, { depth }) => ['-c:a', 'alac', '-sample_fmt', depth === 's16' ? 's16p' : 's32p'],
  // The encoder refuses less than 24 kbps.
  wma: (bitrate) => ['-c:a', 'wmav2', '-b:a', `${Math.max(24, bitrate)}k`],
};

/** The browser's AAC encoder, or a small one in its place, saves loading ffmpeg. Gives nothing where there is none for these settings. */
async function browserAac(wav: Blob, { rate: sampleRate, channels }: { rate: number; channels: number }, bitrate: number, call: AudioCall): Promise<Blob | undefined> {
  // The encoder of Windows quietly changes any other rate to one of these.
  if (![96, 128, 160, 192].includes(bitrate) || typeof AudioEncoder === 'undefined') return undefined;
  const { BlobSource, BufferTarget, canEncodeAudio, Conversion, Input, Mp4OutputFormat, Output, Quality, WAVE } = await loadMedia();
  const quality = new Quality({ bitrate: bitrate * 1000 });
  if (!(await canEncodeAudio('aac', { numberOfChannels: channels, sampleRate, quality }))) return undefined;
  const target = new BufferTarget();
  try {
    using input = new Input({ formats: [WAVE], source: new BlobSource(wav) });
    const conversion = await Conversion.init({
      input,
      output: new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target }),
      audio: { codec: 'aac', quality },
      showWarnings: false,
    });
    if (!conversion.isValid) return undefined;
    call.signal?.addEventListener('abort', () => void conversion.cancel(), { once: true });
    await conversion.execute();
    return new Blob([target.buffer!], { type: audioMime.m4a });
  } catch {
    call.signal?.throwIfAborted();
    return undefined;
  }
}

export async function convertAudio(original: File, options: AudioOptions, range: Range, call: AudioCall = {}): Promise<AudioResult> {
  const { file, details } = await readable(original, call);
  const lossy = lossyAudio.includes(options.format);
  const top = maxBitrate[options.format] ?? 0;
  let bitrate = Math.min(options.bitrate, top || options.bitrate);
  const targetBytes = options.target * 1e6;
  const bySize = options.mode === 'size' && lossy;
  if (bySize) {
    let length = details.duration;
    if (!length) length = (await audioPool.call('analyze', [file, file.name, 1], call)).duration;
    length = Math.max(0.1, (range.end ? Math.min(range.end, length) : length) - range.start);
    bitrate = Math.min(top, Math.floor((targetBytes * 8) / length / 1000));
  }

  const withTags = async <T extends { blob: Blob }>(made: T): Promise<T> =>
    options.keepTags ? { ...made, blob: await audioPool.call('copyTags', [original, made.blob], { signal: call.signal }) } : made;

  const encode = async (rate: number) => {
    const extra = withFfmpeg[options.format];
    if (!extra) return withTags(await audioPool.call('convert', [file, file.name, options, range, rate, ''], call));
    // Processing stays in Rust; ffmpeg only packs the finished samples.
    const settings = { ...options, rate: options.rate || (options.format === 'wma' && details.rate > 48000 ? 48000 : 0) };
    const wav = await audioPool.call('convert', [file, file.name, settings, range, 0, options.depth === 's16' && options.format === 'alac' ? 'wav-s16' : 'wav-s24'], call);
    const quick = options.format === 'm4a' ? await browserAac(wav.blob, wav, rate, call) : undefined;
    if (quick) return withTags({ ...wav, blob: quick });
    const { runFfmpeg } = await import('./ffmpeg');
    const output = `out.${audioExtension(options.format)}`;
    const { blob } = await runFfmpeg({
      ...call,
      input: wav.blob,
      name: 'in.wav',
      passes: [['-i', 'INPUT', ...extra(rate, options), output]],
      output,
      type: audioMime[options.format],
    });
    return withTags({ ...wav, blob });
  };

  let result = await encode(Math.max(6, bitrate));
  // Variable-rate encoders only aim for a rate, so check and correct.
  for (let tries = 0; bySize && result.blob.size > targetBytes && bitrate > 8 && tries < 4; tries++) {
    bitrate = Math.floor(bitrate * Math.min(0.95, (targetBytes / result.blob.size) * 0.98));
    result = await encode(Math.max(6, bitrate));
  }
  return { ...result, format: options.format, bitrate: lossy ? bitrate : undefined, fits: !bySize || result.blob.size <= targetBytes };
}
