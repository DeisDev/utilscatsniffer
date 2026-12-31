import { createEncoder, type WasmMediaEncoder } from 'wasm-media-encoders';
import url from 'wasm-media-encoders/wasm/mp3?url';

let encoder: ReturnType<typeof createEncoder<'audio/mpeg'>> | undefined;
/** One encoder does all pieces, because each has memory of its own. */
const load = () => (encoder ??= createEncoder('audio/mpeg', url));

/** Samples in a frame. */
export const frameLength = (sampleRate: number) => (sampleRate < 32000 ? 576 : 1152);

/** Bit rate, or a quality level for a variable one. */
export type Mp3Settings = { bitrate: number } | { vbrQuality: number };

/**
 * An MP3 frame may keep part of its sound in the free space of those before it.
 * That ties frames together, so pieces made apart cannot simply be joined. Here
 * every frame is reduced to its headers followed by all of its own sound, and
 * `joinMp3` spreads the sound over the frames again.
 */
interface Frame {
  /** Bytes of the frame header, its checksum and the side information. */
  head: number;
  /** Bytes of sound. */
  sound: number;
  /** Bytes of the whole frame. */
  size: number;
  /** How far before this frame its sound begins, and how far it may at most. */
  back: number;
  most: number;
}

const rates = [44100, 48000, 32000];
const bitrates = [
  [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
];

function read(bytes: Uint8Array, at: number): Frame {
  const version = (bytes[at + 1]! >> 3) & 3;
  if (bytes[at] !== 0xff || (bytes[at + 1]! & 0xe6) !== 0xe2) throw new Error('not an MP3 frame');
  const full = version === 3;
  const channels = bytes[at + 3]! >> 6 === 3 ? 1 : 2;
  const start = bytes[at + 1]! & 1 ? 4 : 6;
  const head = start + (full ? (channels === 1 ? 17 : 32) : channels === 1 ? 9 : 17);
  let bit = (at + start) * 8;
  const take = (count: number) => {
    let value = 0;
    for (; count; count--, bit++) value = value * 2 + ((bytes[bit >> 3]! >> (7 - (bit & 7))) & 1);
    return value;
  };
  const back = take(full ? 9 : 8);
  bit += full ? (channels === 1 ? 5 + 4 : 3 + 8) : channels;
  let bits = 0;
  for (let i = 0; i < channels * (full ? 2 : 1); i++) {
    bits += take(12);
    bit += full ? 47 : 51;
  }
  return { head, sound: Math.ceil(bits / 8), size: sizeOf(bytes, at), back, most: full ? 511 : 255 };
}

function rateOf(bytes: Uint8Array, at: number): number {
  const version = (bytes[at + 1]! >> 3) & 3;
  return rates[(bytes[at + 2]! >> 2) & 3]! / (version === 3 ? 1 : version === 2 ? 2 : 4);
}

function sizeOf(bytes: Uint8Array, at: number): number {
  const full = ((bytes[at + 1]! >> 3) & 3) === 3;
  const rate = rateOf(bytes, at);
  const bitrate = bitrates[full ? 0 : 1]![bytes[at + 2]! >> 4]! * 1000;
  return Math.floor(((full ? 144 : 72) * bitrate) / rate) + ((bytes[at + 2]! >> 1) & 1);
}

/** The rate LAME picks for these settings, which is lower than the given one for small files. */
export async function mp3Rate(sampleRate: number, channels: number, settings: Mp3Settings): Promise<number> {
  const encoder = await load();
  encoder.configure({ sampleRate, channels: channels as 1 | 2, ...settings } as never);
  return rateOf(encodeAll(encoder, Array.from({ length: channels }, () => new Float32Array(4608))), 0);
}

export function encodeAll(encoder: WasmMediaEncoder<'audio/mpeg' | 'audio/ogg'>, samples: Float32Array[]): Uint8Array<ArrayBuffer> {
  const pieces: Uint8Array[] = [];
  for (let at = 0; at < samples[0]!.length; at += 65536) pieces.push(encoder.encode(samples.map((channel) => channel.subarray(at, at + 65536)) as never).slice());
  pieces.push(encoder.finalize().slice());
  const bytes = new Uint8Array(pieces.reduce((sum, piece) => sum + piece.length, 0));
  let end = 0;
  for (const piece of pieces) {
    bytes.set(piece, end);
    end += piece.length;
  }
  return bytes;
}

/** Encodes a piece and returns `keep` of its frames after leaving out `lead`. */
export async function encodeMp3(samples: Float32Array[], sampleRate: number, settings: Mp3Settings, lead: number, keep: number): Promise<Uint8Array<ArrayBuffer>> {
  const encoder = await load();
  encoder.configure({ sampleRate, channels: samples.length as 1 | 2, ...settings } as never);
  const bytes = encodeAll(encoder, samples);
  // Frames would not match the samples given.
  if (rateOf(bytes, 0) !== sampleRate) throw new Error('other rate');
  // All sound in a row, without the headers in between.
  const sound = new Uint8Array(bytes.length);
  const out = new Uint8Array(bytes.length);
  let [stored, made] = [0, 0];
  for (let at = 0, i = 0; at + 4 < bytes.length && i < lead + keep; i++) {
    const frame = read(bytes, at);
    sound.set(bytes.subarray(at + frame.head, at + frame.size), stored);
    if (i >= lead) {
      const from = stored - frame.back;
      out.set(bytes.subarray(at, at + frame.head), made);
      out.set(sound.subarray(from, from + frame.sound), made + frame.head);
      made += frame.head + frame.sound;
    }
    stored += frame.size - frame.head;
    at += frame.size;
  }
  return out.slice(0, made);
}

/** Turns the pieces of `encodeMp3` into one file. */
export function* joinMp3(pieces: Uint8Array[]): Generator<Uint8Array<ArrayBuffer>> {
  /** Sound that starts in earlier frames has to be written into them, so the last few stay open. */
  let open: { bytes: Uint8Array<ArrayBuffer>; head: number }[] = [];
  /** Free bytes at the end of the open frames. */
  let free = 0;
  for (const piece of pieces) {
    for (let at = 0; at < piece.length; ) {
      const frame = read(piece, at);
      const head = piece.slice(at, at + frame.head);
      const back = Math.min(free, frame.most);
      // Where two pieces meet there can be less space than the encoder counted on. A higher bit rate makes some.
      while (back + sizeOf(head, 0) - frame.head < frame.sound) {
        if (head[2]! >> 4 === 14) throw new Error('no space');
        head[2]! += 16;
      }
      const start = head[1]! & 1 ? 4 : 6;
      if (frame.most === 511) {
        head[start] = back >> 1;
        head[start + 1] = (head[start + 1]! & 0x7f) | ((back & 1) << 7);
      } else head[start] = back;
      const bytes = new Uint8Array(sizeOf(head, 0));
      bytes.set(head);
      open.push({ bytes, head: frame.head });
      let sound = piece.subarray(at + frame.head, at + frame.head + frame.sound);
      // Fills the space from `back` bytes before this frame on.
      let skip = open.reduce((sum, { bytes, head }) => sum + bytes.length - head, 0) - (bytes.length - frame.head) - back;
      for (const { bytes, head } of open) {
        const room = bytes.length - head;
        if (skip < room) {
          const part = sound.subarray(0, room - skip);
          bytes.set(part, head + skip);
          sound = sound.subarray(part.length);
          skip = 0;
        } else skip -= room;
      }
      free = back + bytes.length - frame.head - frame.sound;
      // Frames that nothing can reach any more are finished.
      let reach = 0;
      let first = open.length;
      while (first > 0 && reach < 511) reach += open[--first]!.bytes.length - open[first]!.head;
      for (const { bytes } of open.slice(0, first)) yield bytes;
      open = open.slice(first);
      at += frame.head + frame.sound;
    }
  }
  for (const { bytes } of open) yield bytes;
}

/** Samples of silence LAME puts before the sound. */
const delay = 576;

/**
 * Makes the frame at the start of a file that tells players how long it is, where to
 * find a moment in it, and how much silence to leave out at both ends.
 */
export class Mp3Header {
  private total = 0;
  private next = 0;
  private head: number[] = [];
  private first = new Uint8Array(4);
  private frames: number[] = [];

  add(bytes: Uint8Array): void {
    // A header can be cut in two by the end of a part.
    for (let at; (at = this.next + this.head.length - this.total) < bytes.length; ) {
      this.head.push(bytes[at]!);
      if (this.head.length < 4) continue;
      const head = Uint8Array.from(this.head);
      if (!this.frames.length) this.first = head;
      this.frames.push(this.next);
      this.next += sizeOf(head, 0);
      this.head = [];
    }
    this.total += bytes.length;
  }

  finish(samples: number, sampleRate: number, variable: boolean): Uint8Array<ArrayBuffer> {
    const head = this.first.slice();
    const full = ((head[1]! >> 3) & 3) === 3;
    const start = 4 + (full ? (head[3]! >> 6 === 3 ? 17 : 32) : head[3]! >> 6 === 3 ? 9 : 17);
    // No checksum or padding, and the lowest bit rate with enough space.
    head[1]! |= 1;
    head[2]! &= 0x0d;
    do head[2]! += 16;
    while (sizeOf(head, 0) < start + 156);
    const frame = new Uint8Array(sizeOf(head, 0));
    frame.set(head);
    const text = new TextEncoder();
    text.encodeInto(variable ? 'Xing' : 'Info', frame.subarray(start));
    const view = new DataView(frame.buffer);
    view.setUint32(start + 4, 7);
    view.setUint32(start + 8, this.frames.length);
    const size = this.total + frame.length;
    view.setUint32(start + 12, size);
    for (let i = 0; i < 100; i++) {
      const offset = this.frames[Math.floor((i / 100) * this.frames.length)]! + frame.length;
      frame[start + 16 + i] = Math.floor((offset / size) * 256);
    }
    const lame = start + 116;
    text.encodeInto('LAME3.100', frame.subarray(lame));
    const rate = rateOf(head, 0);
    const sound = Math.round((samples * rate) / sampleRate);
    const padding = Math.min(4095, Math.max(0, this.frames.length * frameLength(rate) - delay - sound));
    frame[lame + 21] = delay >> 4;
    frame[lame + 22] = ((delay & 15) << 4) | (padding >> 8);
    frame[lame + 23] = padding & 255;
    view.setUint32(lame + 28, size);
    let crc = 0;
    for (const byte of frame.subarray(0, lame + 34)) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >> 1) ^ 0xa001 : crc >> 1;
    }
    view.setUint16(lame + 34, crc);
    return frame;
  }
}
