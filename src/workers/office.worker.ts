/** Runs LibreOffice, which reads and writes the files of nearly every office program. */
import { CodedError, serve, type Context } from '../lib/rpc';
import sizes from '../office/sizes.json';
import { streamParts } from './download';

const urls = import.meta.glob<string>('../office/*.bin', { query: '?url', import: 'default', eager: true });
const parts = Object.keys(sizes).sort();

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

async function start(context: Context) {
  await context.reserve(800e6, 'office').catch(() => {
    throw new CodedError('officeMemory');
  });
  const files = streamParts(parts, (name) => urls[`../office/${name}.bin`]!, sizes, { lanes: context.threads, onProgress: context.progress });
  const take = async (name: string) => {
    const bytes = await files.get(name)!;
    files.delete(name);
    return bytes;
  };
  const program = parts.filter((name) => name.startsWith('wasm-'));
  // Each part goes straight to the compiler, because the whole program would take a lot of memory twice.
  let last: Uint8Array<ArrayBuffer> | undefined;
  const body = new ReadableStream<Uint8Array<ArrayBuffer>>(
    {
      async pull(controller) {
        // Frees the part before, which would stay until the browser cleans up. Older browsers do that later.
        last?.buffer.transfer?.(0);
        last = undefined;
        const name = program.shift();
        if (name) controller.enqueue((last = await take(name)));
        else controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  const compiled = WebAssembly.compileStreaming(new Response(body, { headers: { 'Content-Type': 'application/wasm' } }));
  compiled.catch(() => {});
  const [code, { buffer: data }] = await Promise.all([take('script'), take('data')]);
  const source = new TextDecoder().decode(code);
  const script = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  // It starts a thread per core for pictures, and all of them have to fit into its pool.
  Object.defineProperty(navigator, 'hardwareConcurrency', { value: Math.min(4, navigator.hardwareConcurrency) });
  const module = await new Promise<LibreOffice>((resolve, reject) => {
    const setup = {
      // It grows when a document needs more.
      INITIAL_MEMORY: 128 * 2 ** 20,
      mainScriptUrlOrBlob: script,
      getPreloadedPackage: () => data,
      instantiateWasm(imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void) {
        compiled.then(async (module) => done(await WebAssembly.instantiate(module, imports), module)).catch(reject);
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
