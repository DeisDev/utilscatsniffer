import { createEncoder } from 'wasm-media-encoders';
import mp3Url from 'wasm-media-encoders/wasm/mp3?url';
import oggUrl from 'wasm-media-encoders/wasm/ogg?url';
import { audioMime, type AudioAnalysis, type AudioDetails, type AudioOptions, type AudioResult, type Range } from '../lib/audio-options';
import { extension } from '../lib/files';
import { CodedError, serve, type Context } from '../lib/rpc';
import initAudio, * as rust from '../wasm/audio/audio.js';
import wasmUrl from '../wasm/audio/audio_bg.wasm?url';

let ready: Promise<unknown> | undefined;
const load = () => (ready ??= initAudio({ module_or_path: wasmUrl }));

const reader = new FileReaderSync();
const source = (blob: Blob) =>
  new rust.FileSource((from: number, to: number) => new Uint8Array(reader.readAsArrayBuffer(blob.slice(from, to))), blob.size);

const mp3Rates = [8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000];
const mp3Bitrates = [8, 16, 24, 32, 40, 48, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];

/** Bit rates of the Vorbis quality levels −1 to 10 for stereo at 44.1 kHz. */
const vorbisLevels = [45, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 500];

function vorbisQuality(bitrate: number): number {
  const next = vorbisLevels.findIndex((level) => level >= bitrate);
  if (next <= 0) return next < 0 ? 10 : -1;
  const [low, high] = [vorbisLevels[next - 1]!, vorbisLevels[next]!];
  return next - 2 + (bitrate - low) / (high - low);
}

function settingsFor(options: AudioOptions, range: Range): rust.Settings {
  const settings = new rust.Settings();
  settings.start = range.start;
  settings.end = range.end;
  settings.rate = options.rate;
  settings.channels = options.channels;
  settings.gain_db = options.normalize === 'off' ? options.gain : 0;
  settings.normalize = { off: 0, peak: 1, loudness: 2 }[options.normalize];
  settings.target = options.normalize === 'peak' ? options.peakTarget : options.loudnessTarget;
  settings.fade_in = options.fadeIn;
  settings.fade_out = options.fadeOut;
  settings.dither = options.dither;
  return settings;
}

interface Encoded {
  parts: BlobPart[];
  rate: number;
  channels: number;
  clipped: number;
}

const own = (bytes: Uint8Array) => bytes as Uint8Array<ArrayBuffer>;

/** Formats written entirely by the Rust module. */
function encodeRust(context: Context, blob: Blob, ext: string, format: string, bitrate: number, settings: rust.Settings): Encoded {
  const job = new rust.AudioJob(source(blob), ext, format, bitrate * 1000, settings);
  try {
    const parts: BlobPart[] = [];
    for (let bytes = job.step(); bytes; bytes = job.step()) {
      if (bytes.length) parts.push(own(bytes));
      context.progress(job.progress);
    }
    parts.unshift(own(job.header()));
    return { parts: compact(parts), rate: job.rate, channels: job.channels, clipped: job.clipped };
  } finally {
    job.free();
  }
}

/** Joins thousands of small pieces, which blobs handle slowly. */
function compact(parts: BlobPart[]): BlobPart[] {
  const joined: BlobPart[] = [];
  for (let i = 0; i < parts.length; i += 512) joined.push(new Blob(parts.slice(i, i + 512)));
  return joined;
}

/** LAME and Vorbis take samples from the Rust pipeline. */
async function encodeC(context: Context, blob: Blob, ext: string, options: AudioOptions, bitrate: number, settings: rust.Settings): Promise<Encoded> {
  const mp3 = options.format === 'mp3';
  if (mp3) {
    const rate = settings.rate || rust.probe(source(blob), ext).rate;
    settings.rate = mp3Rates.find((r) => r >= rate) ?? 48000;
  }
  const job = new rust.AudioJob(source(blob), ext, 'pcm', 0, settings);
  try {
    const common = { sampleRate: job.rate, channels: job.channels as 1 | 2 };
    const encoder = await createEncoder(mp3 ? 'audio/mpeg' : 'audio/ogg', mp3 ? mp3Url : oggUrl);
    if (mp3 && options.variable) {
      // LAME's V0 to V9 land near these average rates.
      const level = [245, 225, 190, 175, 165, 130, 115, 100, 85, 65].findIndex((average) => average <= bitrate);
      encoder.configure({ ...common, vbrQuality: level < 0 ? 9 : level } as never);
    } else if (mp3) {
      const top = job.rate < 32000 ? 160 : 320;
      const fitting = mp3Bitrates.filter((b) => b <= Math.min(bitrate, top));
      encoder.configure({ ...common, bitrate: fitting.at(-1) ?? 32 } as never);
    } else {
      // Mono needs roughly half the bits for the same quality level.
      encoder.configure({ ...common, vbrQuality: vorbisQuality(job.channels === 1 ? bitrate * 1.8 : bitrate) } as never);
    }
    const parts: BlobPart[] = [];
    while (job.step()) {
      const samples = [job.channel(0)];
      if (job.channels === 2) samples.push(job.channel(1));
      const bytes = encoder.encode(samples as never);
      if (bytes.length) parts.push(own(bytes.slice()));
      context.progress(job.progress);
    }
    parts.push(own(encoder.finalize().slice()));
    return { parts: compact(parts), rate: job.rate, channels: job.channels, clipped: job.clipped };
  } finally {
    job.free();
  }
}

const handlers = serve({
  async probe(_: Context, blob: Blob, name: string): Promise<AudioDetails> {
    await load();
    try {
      const { codec, rate, channels, bits, duration } = rust.probe(source(blob), extension(name));
      return { codec, rate, channels, bits, duration };
    } catch (error) {
      throw new CodedError('unsupported', String(error));
    }
  },

  async analyze(_: Context, blob: Blob, name: string, buckets: number): Promise<AudioAnalysis> {
    await load();
    const { peaks, duration, loudness, peak } = rust.analyze(source(blob), extension(name), buckets);
    return { peaks, duration, loudness, peak };
  },

  /** `format` is one of the Rust formats, or empty for the one in `options`. */
  async convert(
    context: Context,
    blob: Blob,
    name: string,
    options: AudioOptions,
    range: Range,
    bitrate: number,
    format: string,
  ): Promise<Omit<AudioResult, 'format' | 'fits'>> {
    await load();
    const ext = extension(name);
    const settings = settingsFor(options, range);
    const inC = !format && (options.format === 'mp3' || options.format === 'ogg');
    const { parts, rate, channels, clipped } = inC
      ? await encodeC(context, blob, ext, options, bitrate, settings)
      : encodeRust(context, blob, ext, format || (options.format === 'opus' ? 'opus' : `${options.format}-${options.depth}`), bitrate, settings);
    return { blob: new Blob(parts, { type: format ? 'audio/wav' : audioMime[options.format] }), rate, channels, clipped };
  },

  /** Returns `target` with the tags and cover of `original`, when there are any. */
  async copyTags(_: Context, original: Blob, target: Blob): Promise<Blob> {
    // Tag editing needs the whole file in memory.
    if (target.size > 500e6) return target;
    await load();
    const tagged = rust.copy_tags(source(original), new Uint8Array(await target.arrayBuffer()));
    return tagged ? new Blob([own(tagged)], { type: target.type }) : target;
  },
});

export type AudioWorker = typeof handlers;
