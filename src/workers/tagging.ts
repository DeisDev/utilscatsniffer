/**
 * The tag editor needs a whole file in memory. So it gets one without the sound,
 * which is put back afterwards. Only files that this site made come here, which
 * is why their headers always look the same.
 */
import { pageChecksum } from './ogg';
import { Parts } from './parts';

type Edit = (file: Uint8Array) => Uint8Array | undefined;

const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());
const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
const textAt = (bytes: Uint8Array, at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));

async function edited(target: Blob, edit: Edit, length = target.size): Promise<Blob> {
  const head = edit(await bytesOf(target.slice(0, length)));
  return head ? new Blob([head as Uint8Array<ArrayBuffer>, target.slice(length)]) : target;
}

/** WAV and AIFF get another chunk at the end. `sound` is where the size of the sound is, of which some has to stay. */
async function appendChunk(target: Blob, edit: Edit, sound: number, start: number, little: boolean): Promise<Blob> {
  const header = await bytesOf(target.slice(0, start));
  const short = await bytesOf(target.slice(0, start + 4800));
  if (short.length === target.size) return edited(target, edit);
  viewOf(short).setUint32(4, short.length - 8, little);
  viewOf(short).setUint32(sound, short.length - sound - 4, little);
  const chunk = edit(short)?.slice(short.length);
  if (!chunk) return target;
  const size = target.size - 8 + chunk.length;
  if (size > 0xffffffff) return target;
  viewOf(header).setUint32(4, size, little);
  return new Blob([header, target.slice(start), chunk as Uint8Array<ArrayBuffer>]);
}

async function flacHeader(target: Blob): Promise<number> {
  let at = 4;
  for (let last = false; !last; ) {
    const block = viewOf(await bytesOf(target.slice(at, at + 4))).getUint32(0);
    last = block >>> 31 === 1;
    at += 4 + (block & 0xffffff);
  }
  return at;
}

/** Ends of all pages that are complete. */
function* pages(bytes: Uint8Array): Generator<number> {
  for (let at = 0; at + 27 <= bytes.length; ) {
    const count = bytes[at + 26]!;
    let end = at + 27 + count;
    if (end > bytes.length) return;
    for (let i = 0; i < count; i++) end += bytes[at + 27 + i]!;
    if (end > bytes.length) return;
    yield end;
    at = end;
  }
}

/** Pages count up, so those of the sound move when the tags need more of them. */
async function tagOgg(target: Blob, edit: Edit): Promise<Blob> {
  const start = await bytesOf(target.slice(0, 1 << 18));
  let cut = 0;
  let before = 0;
  for (cut of pages(start)) if (++before === 8) break;
  const head = edit(start.slice(0, cut));
  if (!head) return target;
  const more = [...pages(head)].length - before;
  if (!more) return new Blob([head as Uint8Array<ArrayBuffer>, target.slice(cut)]);
  const parts = new Parts();
  parts.push(head);
  while (cut < target.size) {
    const bytes = await bytesOf(target.slice(cut, cut + (4 << 20)));
    const view = viewOf(bytes);
    let from = 0;
    for (const end of pages(bytes)) {
      view.setUint32(from + 18, view.getUint32(from + 18, true) + more, true);
      view.setUint32(from + 22, 0, true);
      view.setUint32(from + 22, pageChecksum(bytes.subarray(from, end)), true);
      from = end;
    }
    if (!from) throw new Error('not an Ogg file');
    parts.push(from === bytes.length ? bytes : bytes.slice(0, from));
    cut += from;
  }
  return parts.finish();
}

async function atoms(blob: Blob): Promise<{ type: string; from: number; to: number }[]> {
  const found = [];
  for (let from = 0; from + 8 <= blob.size; ) {
    const head = await bytesOf(blob.slice(from, from + 16));
    const short = viewOf(head).getUint32(0);
    const size = short === 1 ? Number(viewOf(head).getBigUint64(8)) : short || blob.size - from;
    if (size < 8) throw new Error('not an MP4 file');
    found.push({ type: textAt(head, 4), from, to: from + size });
    from += size;
  }
  return found;
}

/** Lists of where the pieces of sound are. */
function* offsets(bytes: Uint8Array, from = 0): Generator<Uint8Array> {
  for (let at = from; at + 8 <= bytes.length; ) {
    const size = viewOf(bytes).getUint32(at);
    if (size < 8) return;
    const atom = bytes.subarray(at, at + size);
    const type = textAt(bytes, at + 4);
    if (type === 'stco' || type === 'co64') yield atom;
    else if (['moov', 'trak', 'mdia', 'minf', 'stbl'].includes(type)) yield* offsets(atom, 8);
    at += size;
  }
}

/** The editor corrects where the sound is, as if it always came after the tags. */
async function tagMp4(target: Blob, edit: Edit): Promise<Blob> {
  const own = await atoms(target);
  const empty = Uint8Array.of(0, 0, 0, 8, ...new TextEncoder().encode('mdat'));
  const short = await bytesOf(new Blob(own.map(({ type, from, to }) => (type === 'mdat' ? empty : target.slice(from, to)))));
  const right = own.at(-1)!.type === 'moov' ? [...offsets(short)].map((list) => list.slice()) : [];
  const tagged = edit(short);
  if (!tagged) return target;
  if (right.length) for (const list of offsets(tagged)) list.set(right.shift()!);
  const made = new Blob([tagged as Uint8Array<ArrayBuffer>]);
  const sounds = own.filter(({ type }) => type === 'mdat');
  const parts = (await atoms(made)).map(({ type, from, to }) => {
    const sound = type === 'mdat' && sounds.shift();
    return sound ? target.slice(sound.from, sound.to) : made.slice(from, to);
  });
  return new Blob(parts);
}

export async function editTags(target: Blob, edit: Edit): Promise<Blob> {
  const start = await bytesOf(target.slice(0, 12));
  if (textAt(start, 0) === 'RIFF') return appendChunk(target, edit, 40, 44, true);
  if (textAt(start, 0) === 'FORM') return appendChunk(target, edit, 42, 54, false);
  if (textAt(start, 0) === 'fLaC') return edited(target, edit, await flacHeader(target));
  if (textAt(start, 0) === 'OggS') return tagOgg(target, edit);
  if (textAt(start, 4) === 'ftyp') return tagMp4(target, edit);
  // MP3 has its tags in front too, and a few frames are enough to know it.
  return edited(target, edit, 1 << 16);
}
