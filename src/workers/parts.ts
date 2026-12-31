import { free } from './free';

/**
 * Collects a file while it is written. Finished pieces move into blobs, which
 * the browser can keep on disk, instead of piling up in this worker's memory.
 */
export class Parts {
  #blobs: Blob[] = [];
  #pieces: Uint8Array<ArrayBuffer>[] = [];
  #size = 0;

  /** Takes over the array, which may not be used afterwards. */
  push(bytes: Uint8Array) {
    this.#pieces.push(bytes as Uint8Array<ArrayBuffer>);
    this.#size += bytes.length;
    if (this.#size >= 16e6) this.#pack();
  }

  #pack() {
    this.#blobs.push(new Blob(this.#pieces));
    free(...this.#pieces);
    this.#pieces = [];
    this.#size = 0;
  }

  /** `header` goes first, for formats that only know it at the end. */
  finish(type = '', header?: Uint8Array): Blob {
    this.#pack();
    return new Blob([...(header ? [header as Uint8Array<ArrayBuffer>] : []), ...this.#blobs], { type });
  }
}
