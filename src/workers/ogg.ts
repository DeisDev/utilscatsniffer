import { createEncoder } from 'wasm-media-encoders';
import url from 'wasm-media-encoders/wasm/ogg?url';
import { encodeAll } from './mp3';

let encoder: ReturnType<typeof createEncoder<'audio/ogg'>> | undefined;
/** One encoder does all pieces, because each has memory of its own. */
const load = () => (encoder ??= createEncoder('audio/ogg', url));

/** Encodes a piece of Ogg Vorbis at a quality level. */
export async function encodeOgg(samples: Float32Array[], sampleRate: number, vbrQuality: number): Promise<Uint8Array<ArrayBuffer>> {
  const encoder = await load();
  encoder.configure({ sampleRate, channels: samples.length as 1 | 2, vbrQuality });
  return encodeAll(encoder, samples);
}

interface Block {
  data: Uint8Array;
  /** The sample at its middle, up to which players know the sound after this block. */
  center: number;
  long: number;
}

function* packets(bytes: Uint8Array): Generator<Uint8Array> {
  let from = 0;
  let cut: Uint8Array[] = [];
  for (let at = 0; at < bytes.length; at = from) {
    const count = bytes[at + 26]!;
    from = at + 27 + count;
    let end = from;
    for (let i = 0; i < count; i++) {
      const size = bytes[at + 27 + i]!;
      end += size;
      if (size === 255 && i < count - 1) continue;
      cut.push(bytes.subarray(from, end));
      from = end;
      // A packet can go on in the next page.
      if (size === 255) continue;
      if (cut.length === 1) yield cut[0]!;
      else {
        const whole = new Uint8Array(cut.reduce((sum, part) => sum + part.length, 0));
        let to = 0;
        for (const part of cut) {
          whole.set(part, to);
          to += part.length;
        }
        yield whole;
      }
      cut = [];
    }
  }
}

function read(bytes: Uint8Array, start: number) {
  const [id, comment, setup, ...sound] = packets(bytes);
  /** Lengths of short and long blocks. */
  const sizes = [1 << (id![28]! & 15), 1 << (id![28]! >> 4)];
  let center = start;
  let before = -1;
  const blocks = sound.map((data): Block => {
    const long = (data[0]! >> 1) & 1;
    if (before >= 0) center += (sizes[before]! + sizes[long]!) / 4;
    before = long;
    return { data, center, long };
  });
  return { headers: [id!, comment!, setup!], sizes, blocks };
}

/** Samples after the start and before the end of a piece where the encoder has not settled. */
const unsettled = 16384;

/** Finds two blocks in a row that both pieces have, and returns where the second one is. */
function meet(before: Block[], after: Block[]): [number, number] | undefined {
  const from = after[0]!.center + unsettled;
  const to = Math.min(before.at(-1)!.center, after.at(-1)!.center) - unsettled;
  const same = (a: Block | undefined, b: Block | undefined) => a && b && a.center === b.center && a.long === b.long;
  for (let i = 0, j = 0; i < before.length && j < after.length; ) {
    const [a, b] = [before[i]!, after[j]!];
    if (a.center > to) break;
    if (a.center >= from && same(a, b) && same(before[i + 1], after[j + 1])) return [i + 1, j + 1];
    if (a.center <= b.center) i++;
    else j++;
  }
  return undefined;
}

const crcs = Uint32Array.from({ length: 256 }, (_, i) => {
  let crc = i << 24;
  for (let bit = 0; bit < 8; bit++) crc = crc & 0x80000000 ? (crc << 1) ^ 0x04c11db7 : crc << 1;
  return crc;
});

/** The checksum field itself has to be zero. */
export function pageChecksum(page: Uint8Array): number {
  let crc = 0;
  for (const byte of page) crc = (crc << 8) ^ crcs[(crc >>> 24) ^ byte]!;
  return crc;
}

/**
 * Joins pieces that overlap. Vorbis switches between short and long blocks to suit the
 * sound, so two pieces only fit together where both have the same blocks.
 */
export class OggJoin {
  private last: Block[] = [];
  private sizes: number[] = [];
  private page: Uint8Array[] = [];
  private lengths: number[] = [];
  private size = 0;
  private count = 0;
  private position = 0;

  constructor(
    private rate: number,
    private quality: number,
    private write: (bytes: Uint8Array<ArrayBuffer>) => void,
  ) {}

  /** `samples` are those `bytes` were made from, in case another try is needed. */
  async add(bytes: Uint8Array, start: number, samples: Float32Array[]): Promise<void> {
    let { headers, sizes, blocks } = read(bytes, start);
    if (!start) {
      this.sizes = sizes;
      headers.forEach((packet, i) => {
        this.put(packet, 0);
        if (i !== 1) this.flush();
      });
      this.last = blocks;
      return;
    }
    let found = meet(this.last, blocks);
    if (!found) {
      blocks = await this.again(start, samples);
      found = meet(this.last, blocks);
      if (!found) throw new Error('blocks do not meet');
    }
    for (const { data, center } of this.last.slice(0, found[0])) this.put(data, center);
    this.last = blocks.slice(found[1]);
  }

  /** Starts a piece a little later, so that its blocks lie like those of the piece before. */
  private async again(start: number, samples: Float32Array[]): Promise<Block[]> {
    const [short, long] = this.sizes as [number, number];
    const near = this.last.find((block) => block.long && block.center >= start + 4 * long);
    // Whether the first blocks are short depends on the start too, so one round of places can miss.
    const places = long / short;
    for (let i = 0; near && i < 6 * places; i++) {
      const skip = near.center - start - (short + long) / 4 - ((i % places) * short) / 2 + (Math.floor(i / places) * long) / 2;
      const rest = samples.map((channel) => channel.subarray(skip));
      const encode = async (part: Float32Array[]) => read(await encodeOgg(part, this.rate, this.quality), start + skip).blocks;
      if (meet(this.last, await encode(rest.map((channel) => channel.subarray(0, 4 * unsettled))))) return encode(rest);
    }
    throw new Error('blocks do not meet');
  }

  finish(total: number): void {
    for (const { data, center } of this.last) this.put(data, center);
    this.position = total;
    this.flush(4);
  }

  private put(packet: Uint8Array, position: number) {
    const parts = Math.floor(packet.length / 255) + 1;
    if (this.size > 4096 || this.lengths.length + parts > 255) this.flush();
    for (let i = 1; i < parts; i++) this.lengths.push(255);
    this.lengths.push(packet.length % 255);
    this.page.push(packet);
    this.size += packet.length;
    this.position = position;
  }

  private flush(flags = 0) {
    const head = 27 + this.lengths.length;
    const bytes = new Uint8Array(head + this.size);
    new TextEncoder().encodeInto('OggS', bytes);
    bytes[5] = this.count ? flags : 2;
    const view = new DataView(bytes.buffer);
    view.setBigUint64(6, BigInt(this.position), true);
    view.setUint32(14, 0x43415453, true);
    view.setUint32(18, this.count++, true);
    bytes[26] = this.lengths.length;
    bytes.set(this.lengths, 27);
    let at = head;
    for (const packet of this.page) {
      bytes.set(packet, at);
      at += packet.length;
    }
    view.setUint32(22, pageChecksum(bytes), true);
    this.write(bytes);
    this.page = [];
    this.lengths = [];
    this.size = 0;
  }
}
