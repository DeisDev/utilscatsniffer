/** Runs LibreOffice, which reads and writes the files of nearly every office program. */
import { CodedError, serve, type Context } from '../lib/rpc';
import sizes from '../office/sizes.json';
import { runWhile } from './crew';

const urls = import.meta.glob<string>('../office/*.bin', { query: '?url', import: 'default', eager: true });
type Part = keyof typeof sizes;
const parts = Object.keys(sizes) as Part[];

interface LibreOffice {
  HEAPU8: Uint8Array;
  FS: { writeFile(path: string, data: Uint8Array): void; readFile(path: string): Uint8Array<ArrayBuffer>; unlink(path: string): void; readdir(path: string): string[] };
  _malloc(size: number): number;
  _free(address: number): void;
  _libreofficekit_hook(path: number): number;
  _lok_documentLoadWithOptions(office: number, url: number, options: number): number;
  _lok_documentSaveAs(document: number, url: number, format: number, options: number): number;
  _lok_documentDestroy(document: number): void;
  _lok_getError(office: number): number;
}

let office: { module: LibreOffice; handle: number } | undefined;
let loading: Promise<void> | undefined;

async function download(context: Context): Promise<Map<string, Uint8Array<ArrayBuffer>>> {
  const total = Object.values(sizes).reduce((sum, { packed }) => sum + packed, 0);
  let received = 0;
  const packed = new Map(
    await Promise.all(
      parts.map(async (name) => {
        const response = await fetch(urls[`../office/${name}.bin`]!);
        if (!response.ok) throw new CodedError('download', `${response.status} ${name}`);
        const bytes = new Uint8Array(sizes[name].packed);
        let at = 0;
        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
          bytes.set(chunk, at);
          at += chunk.length;
          context.progress((received += chunk.length) / total);
        }
        return [name, bytes] as const;
      }),
    ).catch((error) => {
      throw error instanceof CodedError ? error : new CodedError('download', String(error));
    }),
  );
  let next = 0;
  const unpacked = await runWhile('unpack', async () => (next < parts.length ? [packed.get(parts[next]!)!, sizes[parts[next++]!].size] : undefined), {
    lanes: Math.min(parts.length, context.threads),
  });
  return new Map(parts.map((name, i) => [name, unpacked[i]!]));
}

async function start(context: Context) {
  await context.reserve(900e6, 'office');
  const files = await download(context);
  const source = new TextDecoder().decode(files.get('script')!);
  const script = URL.createObjectURL(new Blob([files.get('script')!], { type: 'text/javascript' }));
  const helper = URL.createObjectURL(new Blob([files.get('helper')!], { type: 'text/javascript' }));
  const wasm = new Blob(parts.filter((name) => name.startsWith('wasm-')).sort().map((name) => files.get(name)!), { type: 'application/wasm' });
  const data = files.get('data')!.buffer;
  files.clear();
  // It starts a thread per core for pictures, and all of them have to fit into its pool.
  Object.defineProperty(navigator, 'hardwareConcurrency', { value: Math.min(4, navigator.hardwareConcurrency) });
  const module = await new Promise<LibreOffice>((resolve, reject) => {
    const setup = {
      // It grows when a document needs more.
      INITIAL_MEMORY: 256 * 2 ** 20,
      mainScriptUrlOrBlob: script,
      locateFile: (path: string) => (path.endsWith('.worker.js') ? helper : path),
      getPreloadedPackage: () => data,
      instantiateWasm(imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void) {
        WebAssembly.compileStreaming(new Response(wasm))
          .then(async (compiled) => done(await WebAssembly.instantiate(compiled, imports), compiled))
          .catch(reject);
        return {};
      },
      print() {},
      printErr() {},
      onRuntimeInitialized: () => resolve(setup as unknown as LibreOffice),
      onAbort: (reason: unknown) => reject(new Error(`aborted: ${reason}`)),
    };
    (self as unknown as { Module: unknown }).Module = setup;
    // The script expects to run outside a module.
    try {
      (0, eval)(source);
    } catch (error) {
      reject(error);
    }
  });
  office = { module, handle: withText(module, '/instdir/program', (path) => module._libreofficekit_hook(path)) };
  // The spreadsheet part only starts when it is first.
  open(module, new TextEncoder().encode('1'), 'csv', '');
}

function withText<T>(module: LibreOffice, text: string, use: (address: number) => T): T {
  const bytes = new TextEncoder().encode(`${text}\0`);
  const address = module._malloc(bytes.length);
  module.HEAPU8.set(bytes, address);
  try {
    return use(address);
  } finally {
    module._free(address);
  }
}

function lastError({ HEAPU8, _lok_getError }: LibreOffice): string {
  const from = _lok_getError(office!.handle);
  return new TextDecoder().decode(HEAPU8.slice(from, HEAPU8.indexOf(0, from)));
}

export interface OfficeOutput {
  extension: string;
  /** Options of the export filter. */
  filter?: string;
}

/** Opens a document, saves it in each format and closes it. */
function open(module: LibreOffice, bytes: Uint8Array, extension: string, options: string, outputs: OfficeOutput[] = [], onDone?: (done: number) => void): Uint8Array<ArrayBuffer>[] {
  const input = `/tmp/in.${extension}`;
  module.FS.writeFile(input, bytes);
  let document = 0;
  try {
    document = withText(module, `file://${input}`, (url) => withText(module, options, (text) => module._lok_documentLoadWithOptions(office!.handle, url, text)));
    if (!document) {
      const reason = lastError(module);
      throw new CodedError(/password/i.test(reason) ? 'password' : 'decode', reason);
    }
    console.log('HEAP', module.HEAPU8.length / 1048576);
    return outputs.map(({ extension: to, filter = '' }, i) => {
      const path = `/tmp/out.${to}`;
      const saved = withText(module, `file://${path}`, (url) =>
        withText(module, to, (format) => withText(module, filter, (text) => module._lok_documentSaveAs(document, url, format, text))),
      );
      if (!saved) throw new CodedError('encode', lastError(module));
      const result = module.FS.readFile(path);
      module.FS.unlink(path);
      onDone?.((i + 1) / outputs.length);
      return result;
    });
  } finally {
    if (document) module._lok_documentDestroy(document);
    module.FS.unlink(input);
  }
}

const handlers = serve({
  /** Downloads and starts LibreOffice. Later calls return at once. */
  async load(context: Context): Promise<void> {
    loading ??= start(context).catch((error) => {
      loading = undefined;
      throw error;
    });
    return loading;
  },

  async convert(context: Context, file: Blob, extension: string, options: string, outputs: OfficeOutput[]): Promise<Blob[]> {
    // The worker may be new, when another job was stopped in between.
    await handlers.load(context);
    const bytes = new Uint8Array(await file.arrayBuffer());
    return open(office!.module, bytes, extension, options, outputs, (done) => context.progress(done)).map((made) => new Blob([made]));
  },
});

export type OfficeWorker = typeof handlers;
