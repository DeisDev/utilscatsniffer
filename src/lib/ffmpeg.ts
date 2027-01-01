import { FFFSType, FFmpeg } from '@ffmpeg/ffmpeg';
import singleCore from '@ffmpeg/core?url';
import threadedCore from '@ffmpeg/core-mt?url';
import sizes from '../ffmpeg/sizes.json';
import { downloadParts } from '../workers/download';
import type { FrameJob } from '../workers/ffmpeg-frames.worker';
import { budget, mobile, trackWork, type Holder } from './memory';
import { CodedError } from './rpc';

export interface Run {
  input: Blob;
  /** Name with an extension, which helps ffmpeg guess unusual formats. */
  name: string;
  /** One argument list per pass. `INPUT` stands for the input file. */
  passes: string[][];
  output?: string;
  type?: string;
  /** Length of the result in seconds, for progress. */
  duration?: number;
  /** Bytes the run is expected to need. */
  memory?: number;
  signal?: AbortSignal;
  onProgress?: (value: number) => void;
  onLoading?: (loading: boolean) => void;
}

const urls = import.meta.glob<string>('../ffmpeg/*.bin', { query: '?url', import: 'default', eager: true });

let instance: FFmpeg | undefined;
/** Address of the unpacked module, which every restart needs again. */
let wasm: Promise<string> | undefined;
let queue: Promise<unknown> = Promise.resolve();

const holder: Holder = { held: 0, busy: false, evict: unload };

function unload() {
  instance?.terminate();
  instance = undefined;
}

async function reserve(bytes: number) {
  let grant = await budget.take(holder, bytes, 'ffmpeg');
  if (grant === 'restart') {
    unload();
    budget.drop(holder);
    grant = await budget.take(holder, bytes, 'ffmpeg');
  }
  if (grant === 'denied') throw new CodedError('tooLarge');
}

function unpacked(core: 'single' | 'threaded'): Promise<string> {
  const names = Object.keys(sizes).filter((name) => name.startsWith(core)).sort();
  wasm ??= downloadParts(names, (name) => urls[`../ffmpeg/${name}.bin`]!, sizes, { lanes: names.length }).then((parts) =>
    URL.createObjectURL(new Blob([...parts.values()], { type: 'application/wasm' })),
  );
  wasm.catch(() => (wasm = undefined));
  return wasm;
}

async function core(): Promise<{ coreURL: string; wasmURL: string }> {
  // Threads need a cross-origin isolated page. The first visit may not be one.
  // They also take a gigabyte right away, which phones do not have.
  const threaded = crossOriginIsolated && !mobile;
  return {
    coreURL: new URL(threaded ? threadedCore : singleCore, location.href).href,
    wasmURL: await unpacked(threaded ? 'threaded' : 'single'),
  };
}

async function load(): Promise<FFmpeg> {
  if (instance?.loaded) return instance;
  const ffmpeg = new FFmpeg();
  await ffmpeg.load(await core());
  return (instance = ffmpeg);
}

/** Runs one ffmpeg job at a time and returns its output file and log. */
export function runFfmpeg(run: Run): Promise<{ blob: Blob; log: string }> {
  const result = queue.then(() => execute(run));
  queue = result.catch(() => {});
  return result;
}

const execute = (run: Run) => guarded(run.memory, () => runNow(run));

async function guarded<T>(memory = 0, work: () => Promise<T>): Promise<T> {
  const finished = trackWork();
  holder.busy = true;
  try {
    // The threaded build starts with a gigabyte.
    await reserve(Math.max(memory, mobile ? 250e6 : 1.1e9));
    return await work();
  } finally {
    holder.busy = false;
    if (instance) budget.settle();
    else budget.drop(holder);
    finished();
  }
}

async function runNow({ input, name, passes, output, type, duration, signal, onProgress, onLoading }: Run) {
  signal?.throwIfAborted();
  onLoading?.(true);
  const ffmpeg = await load().finally(() => onLoading?.(false));
  // Encoders stay silent for the first seconds.
  onProgress?.(0);
  const lines: string[] = [];
  let pass = 0;
  const onLog = ({ type, message }: { type: string; message: string }) => {
    if (type !== 'stdout') {
      lines.push(message);
      if (lines.length > 400) lines.splice(0, 200);
      return;
    }
    const time = /^out_time=(\d+):(\d+):([\d.]+)/.exec(message);
    if (time && duration) {
      const seconds = Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]);
      onProgress?.(Math.min(1, (pass + Math.min(1, seconds / duration)) / passes.length));
    }
  };
  // Stopping the worker is the only way to interrupt a running encode at once.
  const abort = Promise.withResolvers<never>();
  const onAbort = () => {
    ffmpeg.terminate();
    instance = undefined;
    abort.reject(signal!.reason);
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  ffmpeg.on('log', onLog);
  const safe = safeName(name);
  try {
    const work = async () => {
      await ffmpeg.createDir('/in');
      // Mounted files are read in pieces instead of being copied into memory.
      await ffmpeg.mount(FFFSType.WORKERFS, { blobs: [{ name: safe, data: input }] }, '/in');
      try {
        for (; pass < passes.length; pass++) {
          const args = passes[pass]!.map((arg) => (arg === 'INPUT' ? `/in/${safe}` : arg));
          // The usual status line has no line break, so it would only arrive at the end.
          const code = await ffmpeg.exec(['-hide_banner', '-nostats', '-progress', 'pipe:1', '-y', ...args]);
          if (code !== 0 && output) throw new CodedError(failure(lines), lines.slice(-12).join('\n'));
        }
        let blob = new Blob();
        if (output) {
          blob = new Blob([(await ffmpeg.readFile(output)) as Uint8Array<ArrayBuffer>], { type });
          await ffmpeg.deleteFile(output);
        }
        return { blob, log: lines.join('\n') };
      } finally {
        await ffmpeg.unmount('/in');
        await ffmpeg.deleteDir('/in');
      }
    };
    return await Promise.race([work(), abort.promise]);
  } catch (error) {
    // A failed run can leave the module unusable, so the next one starts fresh.
    ffmpeg.terminate();
    instance = undefined;
    throw error;
  } finally {
    ffmpeg.off('log', onLog);
    signal?.removeEventListener('abort', onAbort);
  }
}

export interface Decoding extends Pick<FrameJob, 'input' | 'sound' | 'video'> {
  name: string;
  /** Bytes per frame. */
  size: number;
  memory: number;
  signal?: AbortSignal;
  onLoading?: (loading: boolean) => void;
  onSound(sound: Blob): Promise<void>;
  /** The next frame waits until this is done. */
  onFrame(frame: Uint8Array<ArrayBuffer>, index: number): Promise<void>;
}

/** Hands out the sound and then every frame of a video. Needs a cross-origin isolated page. */
export function decodeWithFfmpeg(run: Decoding): Promise<void> {
  const result = queue.then(() => {
    // Another ffmpeg would only wait and keep its memory.
    unload();
    budget.drop(holder);
    return guarded(run.memory, () => decodeNow(run));
  });
  queue = result.catch(() => {});
  return result;
}

async function decodeNow({ input, name, sound, video, size, signal, onLoading, onSound, onFrame }: Decoding) {
  signal?.throwIfAborted();
  onLoading?.(true);
  const urls = await core().finally(() => onLoading?.(false));
  const ringStart = 64;
  const shared = new SharedArrayBuffer(ringStart + size * (mobile ? 4 : 12));
  const taken = new Int32Array(shared, 0, 1);
  const ring = new Uint8Array(shared, ringStart);
  const worker = new Worker(new URL('../workers/ffmpeg-frames.worker.ts', import.meta.url), { type: 'module' });
  const finished = Promise.withResolvers<void>();
  const onAbort = () => finished.reject(signal!.reason);
  signal?.addEventListener('abort', onAbort, { once: true });
  const lines: string[] = [];
  let work = Promise.resolve();
  const then = (next: () => Promise<void> | void) => {
    work = work.then(next);
    work.catch(finished.reject);
  };
  worker.onerror = (event) => finished.reject(new Error(event.message || 'worker failed'));
  worker.onmessage = ({ data }: MessageEvent<{ log?: string; sound?: Blob; frame?: number; done?: boolean; error?: string }>) => {
    const { log, sound, frame } = data;
    if (log !== undefined) {
      lines.push(log);
      if (lines.length > 400) lines.splice(0, 200);
    } else if (sound) then(() => onSound(sound));
    else if (frame !== undefined) {
      then(() => {
        const at = (frame * size) % ring.length;
        const own = ring.slice(at, at + size);
        Atomics.add(taken, 0, 1);
        Atomics.notify(taken, 0);
        return onFrame(own, frame);
      });
    } else if (data.done) then(finished.resolve);
    else finished.reject(new CodedError(failure(lines), [data.error, ...lines.slice(-12)].join('\n')));
  };
  worker.postMessage({ ...urls, input, name: safeName(name), sound, video, size, shared, ringStart } satisfies FrameJob);
  try {
    await finished.promise;
  } finally {
    worker.terminate();
    signal?.removeEventListener('abort', onAbort);
  }
}

/** Keeps the extension, which helps ffmpeg guess unusual formats. */
const safeName = (name: string) => `input${/\.[a-z0-9]+$/i.exec(name)?.[0] ?? ''}`;

function failure(lines: string[]): string {
  const text = lines.join('\n');
  if (/does not contain any stream|matches no streams/i.test(text)) return 'noStream';
  if (/Invalid data found|moov atom not found|could not find codec/i.test(text)) return 'decode';
  return /memory|Cannot allocate/i.test(text) ? 'memory' : 'encode';
}

export interface MediaDetails {
  duration: number;
  width: number;
  height: number;
  fps: number;
  video?: string;
  audio?: string;
}

/** Reads details from the summary ffmpeg prints for its input. */
export async function probeWithFfmpeg(input: Blob, name: string, signal?: AbortSignal): Promise<MediaDetails> {
  const { log } = await runFfmpeg({ input, name, passes: [['-i', 'INPUT']], signal });
  const length = /Duration: (\d+):(\d+):([\d.]+)/.exec(log);
  const video = /Video: (\w+).*?, (\d{2,5})x(\d{2,5})/.exec(log);
  const audio = /Audio: (\w+)/.exec(log);
  if (!video && !audio) throw new CodedError('decode', log.slice(-600));
  const turned = /rotation of -?90/.test(log);
  const size = video ? [Number(video[2]), Number(video[3])] : [0, 0];
  if (turned) size.reverse();
  return {
    duration: length ? Number(length[1]) * 3600 + Number(length[2]) * 60 + Number(length[3]) : 0,
    width: size[0]!,
    height: size[1]!,
    fps: Number(/([\d.]+) fps/.exec(log)?.[1] ?? 0),
    video: video?.[1],
    audio: audio?.[1],
  };
}
