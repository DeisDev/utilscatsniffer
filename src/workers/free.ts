/**
 * Browsers only clean up when they notice that a lot of memory is waiting for it, and
 * every worker counts for itself. That adds up, so big buffers are freed right after use.
 */

/** Buffers that belong to one of these arrays alone, also inside lists. */
export function buffersOf(values: unknown[]): ArrayBuffer[] {
  const found = new Set<ArrayBuffer>();
  for (const value of values.flat()) {
    if (ArrayBuffer.isView(value) && value.buffer instanceof ArrayBuffer && value.byteLength === value.buffer.byteLength) found.add(value.buffer);
  }
  return [...found];
}

/** Nothing may use the arrays afterwards. Small ones are not worth it, and older browsers cannot do this. */
export function free(...values: unknown[]) {
  for (const buffer of buffersOf(values)) if (buffer.byteLength > 32768) buffer.transfer?.(0);
}
