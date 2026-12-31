import { createEncoder } from 'wasm-media-encoders';
import mp3Url from 'wasm-media-encoders/wasm/mp3?url';
import oggUrl from 'wasm-media-encoders/wasm/ogg?url';
import { audioMime, type AudioAnalysis, type AudioDetails, type AudioOptions, type AudioResult, type Range } from '../lib/audio-options';
import { extension } from '../lib/files';
import { CodedError, serve, type Context } from '../lib/rpc';
import initAudio, * as rust from '../wasm/audio/audio.js';
import wasmUrl from '../wasm/audio/audio_bg.wasm?url';
import { runWhile } from './crew';
import { Parts } from './parts';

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
  /** The bytes without a type. */
  blob: Blob;
  rate: number;
  channels: number;
  clipped: number;
}

/** Formats written entirely by the Rust module. */
function encodeRust(context: Context, blob: Blob, ext: string, format: string, bitrate: number, settings: rust.Settings): Encoded {
  const job = new rust.AudioJob(source(blob), ext, format, bitrate * 1000, settings);
  try {
    const parts = new Parts();
    for (let bytes = job.step(); bytes; bytes = job.step()) {
      if (bytes.length) parts.push(bytes);
      context.progress(job.progress);
    }
    return { blob: parts.finish('', job.header()), rate: job.rate, channels: job.channels, clipped: job.clipped };
  } finally {
    job.free();
  }
}

/** A helper takes a moment to start, which short sounds do not make up for. */
const lanesFor = (context: Context, blob: Blob, ext: string) => Math.min(8, context.threads, Math.ceil((rust.probe(source(blob), ext).duration || 600) / 15));

function nextSamples(job: rust.AudioJob): Uint8Array | undefined {
  let samples = job.step();
  while (samples && !samples.length) samples = job.step();
  return samples;
}

/** Blocks of FLAC do not depend on each other, so several cores share them. */
async function encodeFlac(context: Context, blob: Blob, ext: string, format: string, settings: rust.Settings): Promise<Encoded> {
  const lanes = lanesFor(context, blob, ext);
  const job = new rust.AudioJob(source(blob), ext, format, 0, settings);
  try {
    job.split();
    const { rate, channels } = job;
    const bits = format.endsWith('16') ? 16 : 24;
    let blocks = 0;
    const made = await runWhile(
      'flac',
      async () => {
        const samples = nextSamples(job);
        if (!samples) return undefined;
        const first = blocks;
        blocks += samples.length / 4 / channels / 4096;
        return [samples, channels, rate, bits, first];
      },
      { lanes, onDone: () => context.progress(job.progress) },
    );
    if (made.length) {
      const smallest = made.reduce((least, part) => Math.min(least, part.smallest), Infinity);
      job.set_frame_sizes(smallest, made.reduce((most, part) => Math.max(most, part.largest), 0));
    }
    return { blob: new Blob([job.header() as Uint8Array<ArrayBuffer>, ...made.map((part) => part.blob)]), rate, channels, clipped: job.clipped };
  } finally {
    job.free();
  }
}

/** Every helper starts two seconds early, after which its packets fit those of the one before. */
async function encodeOpus(context: Context, blob: Blob, ext: string, bitrate: number, settings: rust.Settings): Promise<Encoded> {
  const lanes = lanesFor(context, blob, ext);
  // Below this rate it switches to a mode for speech, which takes longer to settle.
  if (lanes < 2 || bitrate < 48) return encodeRust(context, blob, ext, 'opus', bitrate, settings);
  const job = new rust.AudioJob(source(blob), ext, 'opus', bitrate * 1000, settings);
  try {
    job.split();
    const { rate, channels } = job;
    let count = 0;
    const made = await runWhile(
      'opus',
      async () => {
        const samples = nextSamples(job);
        return samples && [samples, channels, bitrate * 1000, count++ > 0];
      },
      { lanes, onDone: () => context.progress(job.progress) },
    );
    const parts = new Parts();
    made.forEach((packets, i) => parts.push(job.join(packets, i === made.length - 1)));
    return { blob: parts.finish(), rate, channels, clipped: job.clipped };
  } finally {
    job.free();
  }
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
    const parts = new Parts();
    while (job.step()) {
      const samples = [job.channel(0)];
      if (job.channels === 2) samples.push(job.channel(1));
      const bytes = encoder.encode(samples as never);
      if (bytes.length) parts.push(bytes.slice());
      context.progress(job.progress);
    }
    parts.push(encoder.finalize().slice());
    return { blob: parts.finish(), rate: job.rate, channels: job.channels, clipped: job.clipped };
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
    const { blob: made, rate, channels, clipped } = await (inC
      ? encodeC(context, blob, ext, options, bitrate, settings)
      : format
        ? encodeRust(context, blob, ext, format, bitrate, settings)
        : options.format === 'flac'
          ? encodeFlac(context, blob, ext, `flac-${options.depth}`, settings)
          : options.format === 'opus'
            ? encodeOpus(context, blob, ext, bitrate, settings)
            : encodeRust(context, blob, ext, `${options.format}-${options.depth}`, bitrate, settings));
    return { blob: new Blob([made], { type: format ? 'audio/wav' : audioMime[options.format] }), rate, channels, clipped };
  },

  /** Returns `target` with the tags and cover of `original`, when there are any. */
  async copyTags(_: Context, original: Blob, target: Blob): Promise<Blob> {
    // Tag editing needs the whole file in memory.
    if (target.size > 500e6) return target;
    await load();
    const tagged = rust.copy_tags(source(original), new Uint8Array(await target.arrayBuffer()));
    return tagged ? new Blob([tagged as Uint8Array<ArrayBuffer>], { type: target.type }) : target;
  },
});

export type AudioWorker = typeof handlers;
