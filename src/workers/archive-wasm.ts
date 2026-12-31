import initArchive, * as rust from '../wasm/archive/archive.js';
import wasmUrl from '../wasm/archive/archive_bg.wasm?url';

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

/** Compresses one block of a file. Level 0 only calculates its checksum. */
export async function packBlock(block: Blob, method: 'deflate' | 'lzma2' | 'xz', level: number, last: boolean): Promise<Packed> {
  const { crc32, deflate_block, lzma2_block, xz_block } = await loadArchive();
  const bytes = new Uint8Array(await block.arrayBuffer());
  const crc = crc32(bytes);
  if (!level) return { crc };
  const data = method === 'deflate' ? deflate_block(bytes, level, last) : method === 'xz' ? xz_block(bytes, level) : lzma2_block(bytes, level, last);
  // A blob can wait on disk until the others are done.
  return { crc, data: new Blob([data as Uint8Array<ArrayBuffer>]) };
}
