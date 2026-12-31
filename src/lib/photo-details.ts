/** Reads what cameras write into photos. */
export interface PhotoDetails {
  camera?: string;
  lens?: string;
  taken?: Date;
  /** Seconds. */
  exposure?: number;
  aperture?: number;
  sensitivity?: number;
  /** Millimeters. */
  focalLength?: number;
  software?: string;
  author?: string;
  copyright?: string;
  place?: { latitude: number; longitude: number };
}

const text = (codes: number[]) => String.fromCharCode(...codes);

/** Where the block starts, which every format wraps in its own way. */
function find(bytes: Uint8Array): number {
  for (let at = bytes.indexOf(0x45); at >= 0; at = bytes.indexOf(0x45, at + 1)) {
    const name = text([...bytes.subarray(at, at + 4)]);
    if (name !== 'Exif' && name !== 'EXIF') continue;
    // WebP has a length after the name, and others two zeros.
    for (const start of [at + 6, at + 8, at + 14]) if (/^(II\*\0|MM\0\*)$/.test(text([...bytes.subarray(start, start + 4)]))) return start;
  }
  // PNG calls it eXIf.
  const head = text([...bytes.subarray(0, 4)]) === '\x89PNG' ? bytes.length : 0;
  for (let at = 8; at + 12 < head; ) {
    const length = new DataView(bytes.buffer, bytes.byteOffset + at).getUint32(0);
    if (text([...bytes.subarray(at + 4, at + 8)]) === 'eXIf') return at + 8;
    at += length + 12;
  }
  return -1;
}

const sizes = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];

function readTags(view: DataView, little: boolean, start: number): Map<number, string | number[]> {
  const tags = new Map<number, string | number[]>();
  if (start <= 0 || start + 2 > view.byteLength) return tags;
  const count = view.getUint16(start, little);
  for (let i = 0; i < count; i++) {
    const at = start + 2 + i * 12;
    if (at + 12 > view.byteLength) break;
    const [tag, type, length] = [view.getUint16(at, little), view.getUint16(at + 2, little), view.getUint32(at + 4, little)];
    const size = (sizes[type] ?? 0) * length;
    const from = size > 4 ? view.getUint32(at + 8, little) : at + 8;
    if (!size || size > 65536 || from + size > view.byteLength) continue;
    if (type === 2) {
      const bytes = new Uint8Array(view.buffer, view.byteOffset + from, length);
      tags.set(tag, new TextDecoder().decode(bytes).replace(/\0.*$/s, '').trim());
      continue;
    }
    const numbers = Array.from({ length }, (_, j) => {
      if (type === 5 || type === 10) {
        const read = (offset: number) => (type === 5 ? view.getUint32(offset, little) : view.getInt32(offset, little));
        return read(from + j * 8) / (read(from + j * 8 + 4) || 1);
      }
      return type === 3 ? view.getUint16(from + j * 2, little) : type === 4 ? view.getUint32(from + j * 4, little) : view.getUint8(from + j);
    });
    tags.set(tag, numbers);
  }
  return tags;
}

export async function photoDetails(file: Blob): Promise<PhotoDetails | undefined> {
  // HEIC keeps the details after the picture, and nothing else is that long.
  const bytes = new Uint8Array(await file.slice(0, 40e6).arrayBuffer());
  const start = find(bytes);
  if (start < 0) return undefined;
  const view = new DataView(bytes.buffer, start);
  const little = view.getUint8(0) === 0x49;
  const main = readTags(view, little, view.getUint32(4, little));
  const pointer = (tag: number) => (main.get(tag) as number[] | undefined)?.[0] ?? 0;
  const photo = readTags(view, little, pointer(0x8769));
  const position = readTags(view, little, pointer(0x8825));
  const words = (tags: typeof main, tag: number) => (typeof tags.get(tag) === 'string' && tags.get(tag)) as string | undefined || undefined;
  const number = (tag: number) => {
    const value = (photo.get(tag) as number[] | undefined)?.[0];
    return Number.isFinite(value) && value! > 0 ? value : undefined;
  };

  const [maker, model] = [words(main, 0x010f), words(main, 0x0110)];
  const date = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(words(photo, 0x9003) ?? words(main, 0x0132) ?? '')?.slice(1).map(Number);
  const angle = (tag: number, negative: string) => {
    const parts = position.get(tag);
    if (!Array.isArray(parts) || parts.length < 3) return undefined;
    return (parts[0]! + parts[1]! / 60 + parts[2]! / 3600) * (position.get(tag - 1) === negative ? -1 : 1);
  };
  const [latitude, longitude] = [angle(2, 'S'), angle(4, 'W')];
  const details: PhotoDetails = {
    // Models often repeat the maker.
    camera: model && maker && !model.toLowerCase().startsWith(maker.toLowerCase().split(' ')[0]!) ? `${maker} ${model}` : (model ?? maker),
    lens: words(photo, 0xa434),
    taken: date?.[0] ? new Date(date[0], date[1]! - 1, date[2], date[3], date[4], date[5]) : undefined,
    exposure: number(0x829a),
    aperture: number(0x829d),
    sensitivity: number(0x8827),
    focalLength: number(0x920a),
    software: words(main, 0x0131),
    author: words(main, 0x013b),
    copyright: words(main, 0x8298),
    place: latitude !== undefined && longitude !== undefined && (latitude || longitude) ? { latitude, longitude } : undefined,
  };
  return Object.values(details).some((value) => value !== undefined) ? details : undefined;
}
