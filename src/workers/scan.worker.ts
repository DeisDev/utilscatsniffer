/** Finds the text in pictures with Tesseract. */
import { CodedError, serve, type Context } from '../lib/rpc';
import type { Language } from '../lib/scan-options';
import { bytesOf, decodeStill, loadRust, pixels } from './decode';
import { measure } from './measure';

import coreUrl from 'tesseract.js-core/tesseract-core-simd-lstm.wasm?url';
import coreScript from 'tesseract.js-core/tesseract-core-simd-lstm.js?url';
import relaxedUrl from 'tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm?url';
import relaxedScript from 'tesseract.js-core/tesseract-core-relaxedsimd-lstm.js?url';

const data = import.meta.glob<string>('../../node_modules/@tesseract.js-data/*/4.0.0_best_int/*.traineddata.gz', { query: '?url', import: 'default' });

interface Reader {
  Init(folder: null, languages: string, engine: number): number;
  End(): void;
  SetVariable(name: string, value: string): void;
  SetImageFile(orientation: number, angle: number): number;
  FindLines(): void;
  GetGradient(): number;
  Recognize(monitor: null): number;
  GetUTF8Text(): string;
  MeanTextConf(): number;
}

interface Tesseract {
  FS: { writeFile(path: string, data: Uint8Array): void; readFile(path: string): Uint8Array<ArrayBuffer>; unlink(path: string): void };
  TessBaseAPI: new () => Reader;
  TessPDFRenderer: new (name: string, folder: string, textOnly: boolean) => { BeginDocument(title: string): void; AddImage(reader: Reader): void; EndDocument(): void };
  _free(renderer: unknown): void;
}

let module: Promise<Tesseract> | undefined;
let reader: { key: string; api: Reader } | undefined;
let report: ((value: number) => void) | undefined;
const installed = new Set<string>();

/** Whether the browser knows the faster, less strict instructions. */
const relaxed = () => WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 15, 1, 13, 0, 65, 1, 253, 15, 65, 2, 253, 15, 253, 128, 2, 11]));

async function load(): Promise<Tesseract> {
  const [script, wasm] = relaxed() ? [relaxedScript, relaxedUrl] : [coreScript, coreUrl];
  const response = await fetch(script);
  if (!response.ok) throw new CodedError('download');
  // The script expects to run outside a module.
  const create = (0, eval)(`${await response.text()}\nTesseractCore`) as (options: object) => Promise<Tesseract>;
  return create({ locateFile: () => wasm, print() {}, printErr() {}, TesseractProgress: (percent: number) => report?.(Math.max(0, (percent - 30) / 70)) });
}

async function install({ FS }: Tesseract, language: Language) {
  if (installed.has(language)) return;
  const url = await data[`../../node_modules/@tesseract.js-data/${language}/4.0.0_best_int/${language}.traineddata.gz`]!();
  const response = await fetch(url).catch(() => undefined);
  if (!response?.ok) throw new CodedError('download');
  const bytes = new Uint8Array(await response.arrayBuffer());
  // Some servers already unpack it on the way.
  const packed = bytes[0] === 0x1f && bytes[1] === 0x8b;
  FS.writeFile(`${language}.traineddata`, packed ? new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()) : bytes);
  installed.add(language);
}

/** The picture in shades of gray, which is all that reading needs. */
function gray({ data, width, height }: ImageData): Uint8Array {
  const head = new TextEncoder().encode(`P5\n${width} ${height}\n255\n`);
  const out = new Uint8Array(head.length + width * height);
  out.set(head);
  for (let from = 0, to = head.length; from < data.length; from += 4, to++) {
    const alpha = data[from + 3]!;
    const light = (data[from]! * 77 + data[from + 1]! * 151 + data[from + 2]! * 28) >> 8;
    // See-through areas count as paper.
    out[to] = alpha === 255 ? light : (light * alpha + 255 * (255 - alpha)) / 255;
  }
  return out;
}

const handlers = serve({
  /** Downloads what is needed for these languages. Later calls return at once. */
  async load(context: Context, languages: Language[]): Promise<void> {
    await context.reserve(300e6 + languages.length * 40e6, 'scan');
    const tesseract = await (module ??= load());
    await Promise.all(languages.map((language) => install(tesseract, language)));
    const key = languages.join('+');
    if (reader?.key === key) return;
    reader?.api.End();
    reader = undefined;
    const api = new tesseract.TessBaseAPI();
    if (api.Init(null, key, 1) === -1) throw new Error('Tesseract did not start');
    reader = { key, api };
  },

  /** Reads one picture. `layer` asks for a PDF page with the text in place, but invisible. */
  async read(context: Context, picture: Blob, name: string, languages: Language[], dpi: number, layer: boolean): Promise<{ text: string; confidence: number; layer?: Uint8Array<ArrayBuffer> }> {
    const { width, height } = await measure(picture, name);
    await context.reserve(300e6 + languages.length * 40e6 + width * height * 16, 'scan');
    // The worker may be new, when another job was stopped in between.
    await handlers.load({ ...context, reserve: async () => {} }, languages);
    const { FS, TessPDFRenderer, _free } = await module!;
    const { api } = reader!;
    let image = await decodeStill(picture, name);
    // Letters need about 20 pixels, and more than 4500 pixels on a side only cost time.
    const longest = Math.max(image.width, image.height);
    const scale = longest > 4500 ? 4500 / longest : longest < 1000 ? 2 : 1;
    if (scale !== 1) {
      const [to, down] = [Math.round(image.width * scale), Math.round(image.height * scale)];
      image = pixels((await loadRust()).resize(bytesOf(image), image.width, image.height, to, down, 'mitchell'), to, down);
    }
    FS.writeFile('/input', gray(image));
    api.SetVariable('user_defined_dpi', String(Math.round(Math.max(70, dpi * scale))));
    if (api.SetImageFile(1, 0) === 1) throw new CodedError('decode');
    // Straightens photos that were taken at an angle. The PDF needs the text where it was.
    if (!layer) {
      api.FindLines();
      const angle = api.GetGradient();
      if (Math.abs(angle) >= 0.005) api.SetImageFile(1, angle);
    }
    report = context.progress;
    try {
      api.Recognize(null);
      const [text, confidence] = [api.GetUTF8Text(), api.MeanTextConf()];
      if (!layer) return { text, confidence };
      const renderer = new TessPDFRenderer('layer', '/', true);
      renderer.BeginDocument('');
      renderer.AddImage(api);
      renderer.EndDocument();
      _free(renderer);
      const made = FS.readFile('/layer.pdf');
      FS.unlink('/layer.pdf');
      return { text, confidence, layer: made };
    } finally {
      report = undefined;
      FS.unlink('/input');
    }
  },
});

export type ScanWorker = typeof handlers;
