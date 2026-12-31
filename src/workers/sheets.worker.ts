import { CodedError, serve, type Context } from '../lib/rpc';
import type { OfficeFormat } from '../lib/office-options';
import init, * as rust from '../wasm/sheets/sheets.js';
import wasmUrl from '../wasm/sheets/sheets_bg.wasm?url';

let ready: Promise<unknown> | undefined;
const load = () => (ready ??= init({ module_or_path: wasmUrl }));

/** The Rust module reports error codes as messages. */
const coded = (error: unknown) => (error instanceof Error && /^[a-zA-Z]+$/.test(error.message) && error.message !== 'unreachable' ? new CodedError(error.message) : error);

let opened: { file: Blob; extension: string; book: rust.Workbook } | undefined;

async function read(context: Context, file: Blob, extension: string, name: string): Promise<rust.Workbook> {
  if (opened?.file.size === file.size && opened.extension === extension && (opened.file as File).name === (file as File).name && (opened.file as File).lastModified === (file as File).lastModified) return opened.book;
  await context.reserve(80e6 + file.size * (/csv|tsv|tab|txt|json/.test(extension) ? 8 : 40), 'sheets');
  await load();
  opened?.book.free();
  opened = undefined;
  const book = new rust.Workbook(new Uint8Array(await file.arrayBuffer()), extension, name);
  opened = { file, extension, book };
  return book;
}

export interface SheetPreview {
  names: string[];
  rows: string[][];
  total: number;
}

const handlers = serve({
  async preview(context: Context, file: File, extension: string, sheet: number): Promise<SheetPreview> {
    try {
      const book = await read(context, file, extension, 'Sheet1');
      return { names: book.names(), rows: JSON.parse(book.preview(sheet, 200, 60)), total: book.row_count(sheet) };
    } catch (error) {
      throw coded(error);
    }
  },

  /** Writes the values of all sheets. CSV holds a single sheet, so there every sheet becomes a file. */
  async convert(context: Context, file: File, extension: string, format: OfficeFormat, separator: string): Promise<{ name: string; blob: Blob }[]> {
    try {
      const title = file.name.replace(/\.[^.]+$/, '');
      const book = await read(context, file, extension, 'Sheet1');
      const names = book.names();
      const one = (data: Uint8Array | string, type: string) => [{ name: '', blob: new Blob([data as Uint8Array<ArrayBuffer>], { type }) }];
      switch (format) {
        case 'xlsx':
          return one(book.excel(), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        case 'json':
          return one(book.json(), 'application/json');
        case 'html':
          return one(book.html(title), 'text/html');
        case 'md':
          return one(book.markdown(), 'text/markdown');
        default:
          return names.map((name, i) => {
            context.progress(i / names.length);
            return { name, blob: new Blob([book.csv(i, format === 'tsv' ? '\t' : separator) as Uint8Array<ArrayBuffer>], { type: 'text/csv' }) };
          });
      }
    } catch (error) {
      throw coded(error);
    }
  },

  async unlock(context: Context, file: Blob, password: string): Promise<Blob> {
    await context.reserve(80e6 + file.size * 3, 'sheets');
    await load();
    try {
      return new Blob([rust.unlock(new Uint8Array(await file.arrayBuffer()), password) as Uint8Array<ArrayBuffer>]);
    } catch (error) {
      throw coded(error);
    }
  },
});

export type SheetsWorker = typeof handlers;
