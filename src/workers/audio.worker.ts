import { createEncoder } from 'wasm-media-encoders';
import mp3Url from 'wasm-media-encoders/wasm/mp3?url';
import oggUrl from 'wasm-media-encoders/wasm/ogg?url';
import { audioMime, type AudioAnalysis, type AudioDetails, type AudioOptions, type AudioResult, type Range } from '../lib/audio-options';
import { extension } from '../lib/files';
import { loadMedia, ownAac } from '../lib/media';
import { CodedError, serve, type Context } from '../lib/rpc';
import initAudio, * as rust from '../wasm/audio/audio.js';
import wasmUrl from '../wasm/audio/audio_bg.wasm?url';
import { aacDelay, aacPiece, joinAac } from './aac';
import { runWhile } from './crew';
import { free } from './free';
import { frameLength, joinMp3, Mp3Header, mp3Rate, type Mp3Settings } from './mp3';
import { OggJoin } from './ogg';
import { Parts } from './parts';
import { editTags } from './tagging';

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
const lanesFor = (context: Context, blob: Blob, ext: string) => Math.min(8, context.lanes, Math.ceil((rust.probe(source(blob), ext).duration || 600) / 15));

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
      { lanes, give: true, onDone: () => context.progress(job.progress) },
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
      { lanes, give: true, onDone: () => context.progress(job.progress) },
    );
    const parts = new Parts();
    made.forEach((packets, i) => parts.push(job.join(packets, i === made.length - 1)));
    return { blob: parts.finish(), rate, channels, clipped: job.clipped };
  } finally {
    job.free();
  }
}

/** Frames of MP3 per piece, and those before it that LAME needs to sound as if it had run all along. */
const mp3Piece = 800;
const mp3Lead = 100;

/** Cuts the sound into pieces of `keep` samples, with `lead` more before them and `tail` after. */
function cutter(job: rust.AudioJob, keep: number, lead: number, tail: number) {
  let held = Array.from({ length: job.channels }, () => new Float32Array());
  let before = 0;
  let ended = false;
  const cut = {
    /** Samples in all pieces so far. */
    total: 0,
    next() {
      if (ended) return undefined;
      const wanted = before + keep + tail;
      const blocks = held.map((samples) => [samples]);
      let length = held[0]!.length;
      while (length <= wanted && !ended) {
        if (job.step()) {
          blocks.forEach((list, i) => list.push(job.channel(i) as Float32Array<ArrayBuffer>));
          length += blocks[0]!.at(-1)!.length;
          cut.total += blocks[0]!.at(-1)!.length;
        } else ended = true;
      }
      held = blocks.map((list) => {
        const all = new Float32Array(length);
        let at = 0;
        for (const block of list) {
          all.set(block, at);
          at += block.length;
        }
        free(...list);
        return all;
      });
      const whole = held;
      held = whole.map((samples) => samples.slice(before + keep - lead));
      const piece = { samples: ended ? whole : whole.map((samples) => samples.slice(0, wanted)), lead: before, last: ended };
      if (!ended) free(...whole);
      before = lead;
      return piece;
    },
  };
  return cut;
}

async function encodeMp3(context: Context, lanes: number, job: rust.AudioJob, settings: Mp3Settings): Promise<Blob> {
  const { rate } = job;
  const frame = frameLength(rate);
  // A few more frames than wanted, because LAME looks ahead.
  const cut = cutter(job, mp3Piece * frame, mp3Lead * frame, 4 * frame);
  const made = await runWhile(
    'encodeMp3',
    async () => {
      const piece = cut.next();
      return piece && [piece.samples, rate, settings, piece.lead / frame, piece.last ? Infinity : mp3Piece];
    },
    { lanes, give: true, onDone: () => context.progress(job.progress) },
  );
  const parts = new Parts();
  const header = new Mp3Header();
  for (const bytes of joinMp3(made)) {
    header.add(bytes);
    parts.push(bytes);
  }
  return parts.finish('', header.finish(cut.total, rate, 'vbrQuality' in settings));
}

/** Samples per piece of Vorbis, and those it shares with the one before. */
const oggPiece = 860 * 1024;
const oggLead = 96 * 1024;

async function encodeOgg(context: Context, lanes: number, job: rust.AudioJob, quality: number): Promise<Blob> {
  const { rate } = job;
  const cut = cutter(job, oggPiece, oggLead, 0);
  const parts = new Parts();
  const file = new OggJoin(rate, quality, (bytes) => parts.push(bytes));
  const waiting = new Map<number, Float32Array[]>();
  const done = new Map<number, Uint8Array>();
  let count = 0;
  let joined = 0;
  let joining = Promise.resolve();
  await runWhile(
    'encodeOgg',
    async () => {
      const piece = cut.next();
      if (!piece) return undefined;
      waiting.set(count++, piece.samples);
      return [piece.samples, rate, quality];
    },
    {
      lanes,
      onDone: (_, bytes, index) => {
        context.progress(job.progress);
        done.set(index, bytes);
        for (let ready; (ready = done.get(joined)); joined++) {
          const [made, i, samples] = [ready, joined, waiting.get(joined)!];
          done.delete(i);
          waiting.delete(i);
          joining = joining.then(() => file.add(made, i && i * oggPiece - oggLead, samples));
        }
      },
    },
  );
  await joining;
  file.finish(cut.total);
  return parts.finish();
}

/** LAME and Vorbis take samples from the Rust pipeline. */
async function encodeC(context: Context, blob: Blob, ext: string, options: AudioOptions, bitrate: number, settings: rust.Settings, split = true): Promise<Encoded> {
  const mp3 = options.format === 'mp3';
  if (mp3) {
    const rate = settings.rate || rust.probe(source(blob), ext).rate;
    settings.rate = mp3Rates.find((r) => r >= rate) ?? 48000;
  }
  const lanes = split ? lanesFor(context, blob, ext) : 1;
  const job = new rust.AudioJob(source(blob), ext, 'pcm', 0, settings);
  try {
    const common = { sampleRate: job.rate, channels: job.channels as 1 | 2 };
    let quality;
    if (mp3 && options.variable) {
      // LAME's V0 to V9 land near these average rates.
      const level = [245, 225, 190, 175, 165, 130, 115, 100, 85, 65].findIndex((average) => average <= bitrate);
      quality = { vbrQuality: level < 0 ? 9 : level };
    } else if (mp3) {
      const top = job.rate < 32000 ? 160 : 320;
      quality = { bitrate: mp3Bitrates.filter((b) => b <= Math.min(bitrate, top)).at(-1) ?? 32 };
    } else {
      // Mono needs roughly half the bits for the same quality level.
      quality = { vbrQuality: vorbisQuality(job.channels === 1 ? bitrate * 1.8 : bitrate) };
    }
    if (mp3) {
      // Pieces only fit together at the rate LAME writes, and the Rust resampler is better than its own.
      const rate = await mp3Rate(job.rate, job.channels, quality as Mp3Settings);
      if (rate !== job.rate) {
        settings.rate = rate;
        return await encodeC(context, blob, ext, options, bitrate, settings, split);
      }
    }
    if (lanes > 1) {
      const whole = await (mp3 ? encodeMp3(context, lanes, job, quality) : encodeOgg(context, lanes, job, quality.vbrQuality!)).catch(() => undefined);
      // Rarely pieces do not fit together, and then it only works in one go.
      if (!whole) return await encodeC(context, blob, ext, options, bitrate, settings, false);
      return { blob: whole, rate: job.rate, channels: job.channels, clipped: job.clipped };
    }
    const encoder = await createEncoder(mp3 ? 'audio/mpeg' : 'audio/ogg', mp3 ? mp3Url : oggUrl);
    encoder.configure({ ...common, ...quality } as never);
    const parts = new Parts();
    const header = new Mp3Header();
    const add = (bytes: Uint8Array) => {
      if (mp3) header.add(bytes);
      parts.push(bytes.slice());
    };
    let total = 0;
    while (job.step()) {
      const samples = [job.channel(0)];
      total += samples[0]!.length;
      if (job.channels === 2) samples.push(job.channel(1));
      const bytes = encoder.encode(samples as never);
      if (bytes.length) add(bytes);
      context.progress(job.progress);
    }
    add(encoder.finalize());
    return { blob: parts.finish('', mp3 ? header.finish(total, job.rate, options.variable) : undefined), rate: job.rate, channels: job.channels, clipped: job.clipped };
  } finally {
    job.free();
  }
}

/** Encodes with the browser. Gives nothing where it cannot do these settings. */
async function encodeAac(context: Context, blob: Blob, ext: string, bitrate: number, settings: rust.Settings, split = true): Promise<Encoded | undefined> {
  // The encoder of Windows quietly changes any other rate to one of these.
  if (![96, 128, 160, 192].includes(bitrate) || typeof AudioEncoder === 'undefined') return undefined;
  const { AudioSample, AudioSampleSource, BufferTarget, canEncodeAudio, EncodedAudioPacketSource, EncodedPacket, Mp4OutputFormat, Output, Quality } = await loadMedia();
  const quality = new Quality({ bitrate: bitrate * 1000 });
  const job = new rust.AudioJob(source(blob), ext, 'pcm', 0, settings);
  const target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
  try {
    const { rate, channels } = job;
    if (!(await canEncodeAudio('aac', { numberOfChannels: channels, sampleRate: rate, quality }))) return undefined;
    // Browsers run their own encoders one after the other, so only the one that comes with the site gains from more cores.
    const lanes = split && ownAac ? lanesFor(context, blob, ext) : 1;
    if (lanes > 1) {
      const cut = cutter(job, aacPiece.keep, aacPiece.lead, aacPiece.tail);
      const made = await runWhile(
        'encodeAacPiece',
        async () => {
          const piece = cut.next();
          return piece && [piece.samples, rate, bitrate * 1000, !piece.lead, piece.last];
        },
        { lanes, give: true, onDone: () => context.progress(job.progress) },
      );
      const packets = new EncodedAudioPacketSource('aac');
      output.addAudioTrack(packets);
      await output.start();
      const { codec, description } = made[0]!;
      const meta = { decoderConfig: { codec, description, numberOfChannels: channels, sampleRate: rate } };
      let count = 0;
      for (const packet of joinAac(made)) await packets.add(new EncodedPacket(packet, 'key', (count++ * 1024 - aacDelay) / rate, 1024 / rate), meta);
      await output.finalize();
      return { blob: new Blob([target.buffer!]), rate, channels, clipped: job.clipped };
    }
    const sound = new AudioSampleSource({ codec: 'aac', quality });
    output.addAudioTrack(sound);
    await output.start();
    let total = 0;
    while (job.step()) {
      const planes = Array.from({ length: channels }, (_, i) => job.channel(i));
      const length = planes[0]!.length;
      if (!length) continue;
      const data = new Float32Array(length * channels);
      planes.forEach((plane, i) => data.set(plane, i * length));
      using sample = new AudioSample({ data, format: 'f32-planar', numberOfChannels: channels, sampleRate: rate, timestamp: total / rate });
      total += length;
      await sound.add(sample);
      context.progress(job.progress);
    }
    await output.finalize();
    return { blob: new Blob([target.buffer!]), rate, channels, clipped: job.clipped };
  } catch {
    await output.cancel().catch(() => {});
    // Rarely pieces do not fit together, and then it only works in one go.
    return split && ownAac ? encodeAac(context, blob, ext, bitrate, settings, false) : undefined;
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

  async encodeAac(context: Context, blob: Blob, name: string, options: AudioOptions, range: Range, bitrate: number): Promise<Omit<AudioResult, 'format' | 'fits'> | undefined> {
    await load();
    const made = await encodeAac(context, blob, extension(name), bitrate, settingsFor(options, range));
    return made && { ...made, blob: new Blob([made.blob], { type: audioMime.m4a }) };
  },

  /** Returns `target` with the tags and cover of `original`, when there are any. */
  async copyTags(_: Context, original: Blob, target: Blob): Promise<Blob> {
    await load();
    const tagged = await editTags(target, (file) => rust.copy_tags(source(original), file));
    return tagged.slice(0, undefined, target.type);
  },
});

export type AudioWorker = typeof handlers;
