import { CodedError } from './rpc';

export const fontFormats = ['woff2', 'woff', 'sfnt'] as const;
export interface FontOptions {
  format: (typeof fontFormats)[number];
}
export const fontDefaults: FontOptions = { format: 'woff2' };

export interface FontResult {
  blob: Blob;
  extension: string;
}

const pipe = async (data: Uint8Array<ArrayBuffer>, stream: CompressionStream | DecompressionStream) =>
  new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(stream)).arrayBuffer());

interface Table {
  tag: number;
  checksum: number;
  data: Uint8Array<ArrayBuffer>;
}

const padded = (size: number) => (size + 3) & ~3;

async function fromWoff(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const view = new DataView(bytes.buffer);
  const flavor = view.getUint32(4);
  const tables: Table[] = [];
  for (let i = 0; i < view.getUint16(12); i++) {
    const [tag, offset, packed, size, checksum] = [0, 4, 8, 12, 16].map((at) => view.getUint32(44 + i * 20 + at)) as [number, number, number, number, number];
    const data = bytes.slice(offset, offset + packed);
    tables.push({ tag, checksum, data: packed < size ? await pipe(data, new DecompressionStream('deflate')) : data });
  }
  const { length } = tables;
  const power = Math.floor(Math.log2(length));
  let at = 12 + length * 16;
  const out = new Uint8Array(tables.reduce((sum, { data }) => sum + padded(data.length), at));
  const head = new DataView(out.buffer);
  head.setUint32(0, flavor);
  [length, 16 << power, power, length * 16 - (16 << power)].forEach((value, i) => head.setUint16(4 + i * 2, value));
  tables.forEach(({ tag, checksum, data }, i) => {
    [tag, checksum, at, data.length].forEach((value, n) => head.setUint32(12 + i * 16 + n * 4, value));
    out.set(data, at);
    at += padded(data.length);
  });
  return out;
}

async function toWoff(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const view = new DataView(bytes.buffer);
  const count = view.getUint16(4);
  const tables = await Promise.all(
    Array.from({ length: count }, async (_, i) => {
      const [tag, checksum, offset, size] = [0, 4, 8, 12].map((at) => view.getUint32(12 + i * 16 + at)) as [number, number, number, number];
      const data = bytes.slice(offset, offset + size);
      const packed = await pipe(data, new CompressionStream('deflate'));
      return { tag, checksum, size, data: packed.length < size ? packed : data };
    }),
  );
  let at = 44 + count * 20;
  const out = new Uint8Array(tables.reduce((sum, { data }) => sum + padded(data.length), at));
  const head = new DataView(out.buffer);
  const plain = tables.reduce((sum, { size }) => sum + padded(size), 12 + count * 16);
  [0x774f4646, view.getUint32(0), out.length].forEach((value, i) => head.setUint32(i * 4, value));
  head.setUint16(12, count);
  head.setUint32(16, plain);
  head.setUint16(20, 1);
  tables.forEach(({ tag, checksum, size, data }, i) => {
    [tag, at, data.length, size, checksum].forEach((value, n) => head.setUint32(44 + i * 20 + n * 4, value));
    out.set(data, at);
    at += padded(data.length);
  });
  return out;
}

/** Changes how a font is packed. Its letters stay exactly the same. */
export async function convertFont(file: File, { format }: FontOptions): Promise<FontResult> {
  let bytes: Uint8Array<ArrayBuffer> = new Uint8Array(await file.arrayBuffer());
  const kind = String.fromCharCode(...bytes.subarray(0, 4));
  if (kind === 'ttcf') throw new CodedError('fontCollection');
  try {
    if (kind === 'wOFF') bytes = await fromWoff(bytes);
    else if (kind === 'wOF2') bytes = Uint8Array.from(await (await import('woff2-encoder')).decompress(bytes));
    const flavor = new DataView(bytes.buffer).getUint32(0);
    if (![0x00010000, 0x4f54544f, 0x74727565].includes(flavor)) throw new CodedError('decode');
    if (format === 'sfnt') return { blob: new Blob([bytes], { type: 'font/sfnt' }), extension: flavor === 0x4f54544f ? 'otf' : 'ttf' };
    const packed = format === 'woff' ? await toWoff(bytes) : Uint8Array.from(await (await import('woff2-encoder')).compress(bytes));
    return { blob: new Blob([packed], { type: `font/${format}` }), extension: format };
  } catch (error) {
    throw error instanceof CodedError ? error : new CodedError('decode', String(error));
  }
}
