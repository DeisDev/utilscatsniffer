import initArchive, * as rust from '../wasm/archive/archive.js';
import wasmUrl from '../wasm/archive/archive_bg.wasm?url';
import { loadStrips } from './strips';

let ready: Promise<unknown> | undefined;

export async function loadArchive() {
  await (ready ??= initArchive({ module_or_path: wasmUrl }));
  return rust;
}

export interface Packed {
  /** Missing when the block did not get smaller. */
  data?: Blob;
  crc: number;
}

/**
 * Compresses one block of a file. Level 0 only calculates its checksum. The
 * block starts with `history` bytes of the one before, which are only looked at.
 * LZMA looks back over `dictionary` bytes.
 */
export async function packBlock(block: Blob, method: 'deflate' | 'lzma2' | 'xz', level: number, last: boolean, history: number, dictionary: number): Promise<Packed> {
  const { checksum, compress } = await loadStrips();
  const bytes = new Uint8Array(await block.arrayBuffer());
  const crc = checksum(bytes.subarray(history));
  if (!level) return { crc };
  let data;
  if (method === 'deflate') {
    // Its levels go up to 12, and the last two take far longer for next to nothing.
    data = compress(bytes, history, last, level === 9 ? 10 : level);
  } else {
    const { lzma2_block, xz_block } = await loadArchive();
    data = method === 'xz' ? xz_block(bytes, level, dictionary) : lzma2_block(bytes, level, dictionary, last);
  }
  // A blob can wait on disk until the others are done.
  return { crc, data: new Blob([data as Uint8Array<ArrayBuffer>]) };
}
