/** File formats around compressed data. Everything is joined as blobs, so no file is copied into memory. */

export interface Entry {
  path: string;
  file: File;
}

class Bytes {
  #parts: number[] = [];

  /** Little-endian numbers of `size` bytes. */
  add(size: number, ...values: number[]): this {
    for (let value of values) {
      for (let i = 0; i < size; i++) {
        this.#parts.push(value % 256);
        value = Math.floor(value / 256);
      }
    }
    return this;
  }

  raw(bytes: Iterable<number>): this {
    for (const byte of bytes) this.#parts.push(byte);
    return this;
  }

  get length() {
    return this.#parts.length;
  }

  done(): Uint8Array<ArrayBuffer> {
    return Uint8Array.from(this.#parts);
  }
}

const utf8 = new TextEncoder();

// ZIP

export interface ZipEntry extends Entry {
  /** The compressed file, or nothing to store it as it is. */
  packed?: Blob;
  crc: number;
}

const most = 0xffffffff;

export function zipFile(entries: ZipEntry[]): Blob {
  const parts: BlobPart[] = [];
  const directory: BlobPart[] = [];
  let offset = 0;
  let directorySize = 0;
  for (const { path, file, packed, crc } of entries) {
    const name = utf8.encode(path);
    const data = packed ?? file;
    const time = new Date(file.lastModified);
    // ZIP dates start in 1980.
    const old = time.getFullYear() < 1980;
    const clock = old ? 0 : (time.getHours() << 11) | (time.getMinutes() << 5) | (time.getSeconds() >> 1);
    const day = old ? 0x21 : ((time.getFullYear() - 1980) << 9) | ((time.getMonth() + 1) << 5) | time.getDate();
    const big = file.size >= most || data.size >= most;
    const far = offset >= most;
    const common = (sizes: boolean) =>
      new Bytes().add(2, big || far ? 45 : 20, 0x0800, packed ? 8 : 0, clock, day).add(4, crc, sizes ? data.size : most, sizes ? file.size : most);
    const extra = new Bytes();
    if (big) extra.add(2, 1, 16).add(8, file.size, data.size);
    const head = new Bytes().add(4, 0x04034b50).raw(common(!big).done()).add(2, name.length, extra.length).raw(name).raw(extra.done()).done();
    parts.push(head, data);

    const wide = new Bytes();
    if (big) wide.add(8, file.size, data.size);
    if (far) wide.add(8, offset);
    const more = new Bytes();
    if (wide.length) more.add(2, 1, wide.length).raw(wide.done());
    const record = new Bytes()
      .add(4, 0x02014b50)
      .add(2, 45)
      .raw(common(!big).done())
      .add(2, name.length, more.length, 0, 0, 0)
      .add(4, 0, far ? most : offset)
      .raw(name)
      .raw(more.done())
      .done();
    directory.push(record);
    directorySize += record.length;
    offset += head.length + data.size;
  }
  const end = new Bytes();
  const count = entries.length;
  if (count >= 0xffff || offset >= most || directorySize >= most) {
    end.add(4, 0x06064b50).add(8, 44).add(2, 45, 45).add(4, 0, 0).add(8, count, count, directorySize, offset);
    end.add(4, 0x07064b50, 0).add(8, offset + directorySize).add(4, 1);
  }
  const short = Math.min(count, 0xffff);
  end.add(4, 0x06054b50).add(2, 0, 0, short, short).add(4, Math.min(directorySize, most), Math.min(offset, most)).add(2, 0);
  return new Blob([...parts, ...directory, end.done()], { type: 'application/zip' });
}

// TAR

function tarHeader(name: Uint8Array, size: number, modified: number, type: string): Uint8Array<ArrayBuffer> {
  const block = new Uint8Array(512);
  const text = (at: number, value: string) => block.set(utf8.encode(value), at);
  const octal = (at: number, width: number, value: number) => {
    if (value < 8 ** (width - 1)) return text(at, `${Math.floor(value).toString(8).padStart(width - 1, '0')}\0`);
    // Bigger numbers are written in binary, marked by the first bit.
    for (let i = width - 1; i > 0; i--, value = Math.floor(value / 256)) block[at + i] = value % 256;
    block[at] = 0x80;
  };
  block.set(name.subarray(0, 100));
  octal(100, 8, 0o644);
  octal(108, 8, 0);
  octal(116, 8, 0);
  octal(124, 12, size);
  octal(136, 12, Math.max(0, modified / 1000));
  text(156, type);
  text(257, 'ustar  \0');
  text(148, '        ');
  text(148, `${block.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0')}\0 `);
  return block;
}

const padding = (size: number) => new Uint8Array((512 - (size % 512)) % 512);

export function tarFile(entries: Entry[]): Blob {
  const parts: BlobPart[] = [];
  for (const { path, file } of entries) {
    const name = utf8.encode(path);
    if (name.length > 100) {
      // GNU tar puts long names into an entry of their own.
      const long = new Uint8Array(name.length + 1);
      long.set(name);
      parts.push(tarHeader(utf8.encode('././@LongLink'), long.length, 0, 'L'), long, padding(long.length));
    }
    parts.push(tarHeader(name, file.size, file.lastModified, '0'), file, padding(file.size));
  }
  return new Blob([...parts, new Uint8Array(1024)], { type: 'application/x-tar' });
}

export const gzipFile = (blocks: Blob[], crc: number, size: number): Blob =>
  new Blob([Uint8Array.of(0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 255), ...blocks, new Bytes().add(4, crc, size % 2 ** 32).done()], { type: 'application/gzip' });

// 7z

/** 7z numbers put the count of extra bytes into the first bits. */
function varint(value: number): number[] {
  const extra: number[] = [];
  let first = 0;
  let mask = 0x80;
  for (let i = 0; i < 8; i++) {
    if (value < 2 ** (7 * (i + 1))) {
      return [first | Math.floor(value / 2 ** (8 * i)), ...extra.map((_, at) => Math.floor(value / 2 ** (8 * at)) % 256)];
    }
    extra.push(0);
    first |= mask;
    mask >>= 1;
  }
  return [0xff, ...new Bytes().add(8, value).done()];
}

/** The smallest dictionary code that holds `size` bytes. */
function dictionaryCode(size: number): number {
  for (let code = 0; code < 40; code++) if ((2 | (code & 1)) * 2 ** ((code >> 1) + 11) >= size) return code;
  return 40;
}

function bits(values: boolean[]): number[] {
  const out = new Array<number>(Math.ceil(values.length / 8)).fill(0);
  values.forEach((value, i) => value && (out[i >> 3]! |= 0x80 >> (i & 7)));
  return out;
}

/** One LZMA2 stream with all files. `crcs` belong to the files that are not empty. */
export function sevenZipFile(entries: Entry[], blocks: Blob[], crcs: number[], dictionary: number, crc32: (bytes: Uint8Array) => number): Blob {
  const filled = entries.filter(({ file }) => file.size);
  const total = filled.reduce((sum, { file }) => sum + file.size, 0);
  const packed = blocks.reduce((sum, block) => sum + block.size, 0);
  const header = new Bytes().raw([1]);
  if (filled.length) {
    header.raw([4]);
    header.raw([6, ...varint(0), ...varint(1), 9, ...varint(packed), 0]);
    header.raw([7, 11, 1, 0, 1, 0x21, 0x21, 1, dictionaryCode(dictionary), 12, ...varint(total), 0]);
    header.raw([8, 13, ...varint(filled.length), 9]);
    for (const { file } of filled.slice(0, -1)) header.raw(varint(file.size));
    header.raw([10, 1]).add(4, ...crcs);
    header.raw([0, 0]);
  }
  header.raw([5, ...varint(entries.length)]);
  const property = (id: number, content: Uint8Array) => header.raw([id, ...varint(content.length)]).raw(content);
  if (filled.length < entries.length) {
    const empty = entries.map(({ file }) => !file.size);
    property(14, Uint8Array.from(bits(empty)));
    property(15, Uint8Array.from(bits(empty.filter(Boolean))));
  }
  const names = new Bytes().raw([0]);
  for (const { path } of entries) {
    for (let i = 0; i < path.length; i++) names.add(2, path.charCodeAt(i));
    names.add(2, 0);
  }
  property(17, names.done());
  const times = new Bytes().raw([1, 0]);
  // Windows counts tenths of microseconds since 1601.
  for (const { file } of entries) {
    const ticks = (BigInt(Math.max(0, Math.floor(file.lastModified))) + 11_644_473_600_000n) * 10_000n;
    times.add(4, Number(ticks & 0xffffffffn), Number(ticks >> 32n));
  }
  property(20, times.done());
  header.raw([0, 0]);

  const end = header.done();
  const start = new Bytes().add(8, packed, end.length).add(4, crc32(end)).done();
  const signature = new Bytes().raw([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 4]).add(4, crc32(start)).raw(start).done();
  return new Blob([signature, ...blocks, end], { type: 'application/x-7z-compressed' });
}
