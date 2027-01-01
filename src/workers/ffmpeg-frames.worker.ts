/**
 * Runs ffmpeg as a decoder only. It never stops to handle messages, so frames go
 * through shared memory, and it waits there until the page has taken some.
 */
interface Stream {
  seekable: boolean;
}

interface Core {
  FS: {
    mkdir(path: string): void;
    mount(type: unknown, options: unknown, path: string): void;
    filesystems: { WORKERFS: unknown };
    makedev(major: number, minor: number): number;
    registerDevice(device: number, handlers: { open(stream: Stream): void; close(): void; write(stream: Stream, buffer: Int8Array, offset: number, length: number): number }): void;
    mkdev(path: string, mode: number, device: number): void;
    readFile(path: string): Uint8Array<ArrayBuffer>;
  };
  exec(...args: string[]): void;
  ret: number;
  reset(): void;
  setLogger(log: (line: { message: string }) => void): void;
}

export interface FrameJob {
  coreURL: string;
  wasmURL: string;
  input: Blob;
  name: string;
  /** Arguments that write the sound to a file, and its name. */
  sound?: { args: string[]; output: string };
  /** Arguments that write frames to `FRAMES`. */
  video: string[];
  /** Bytes per frame. */
  size: number;
  /** A counter of the frames that were taken, and room for some frames from `ringStart` on. */
  shared: SharedArrayBuffer;
  ringStart: number;
}

self.onmessage = async ({ data: job }: MessageEvent<FrameJob>) => {
  const { coreURL, wasmURL, size, shared, ringStart } = job;
  try {
    const { default: create } = (await import(/* @vite-ignore */ coreURL)) as { default(options: unknown): Promise<Core> };
    const core = await create({ mainScriptUrlOrBlob: `${coreURL}#${btoa(JSON.stringify({ wasmURL }))}` });
    const { FS } = core;
    core.setLogger(({ message }) => self.postMessage({ log: message }));
    FS.mkdir('/in');
    FS.mount(FS.filesystems.WORKERFS, { blobs: [{ name: job.name, data: job.input }] }, '/in');

    const taken = new Int32Array(shared, 0, 1);
    const ring = new Int8Array(shared, ringStart);
    const slots = ring.length / size;
    let made = 0;
    let filled = 0;
    const device = FS.makedev(64, 0);
    FS.registerDevice(device, {
      open(stream) {
        stream.seekable = false;
      },
      close() {},
      write(_, buffer, offset, length) {
        for (let done = 0; done < length; ) {
          for (let count = Atomics.load(taken, 0); made - count >= slots; count = Atomics.load(taken, 0)) Atomics.wait(taken, 0, count);
          const part = Math.min(size - filled, length - done);
          ring.set(buffer.subarray(offset + done, offset + done + part), (made % slots) * size + filled);
          done += part;
          filled += part;
          if (filled < size) continue;
          filled = 0;
          self.postMessage({ frame: made++ });
        }
        return length;
      },
    });
    FS.mkdev('/frames', 0o666, device);

    const run = (args: string[]) => {
      core.exec('-hide_banner', '-y', ...args.map((arg) => ({ INPUT: `/in/${job.name}`, FRAMES: '/frames' })[arg] ?? arg));
      const code = core.ret;
      core.reset();
      if (code) throw new Error(`ffmpeg stopped with ${code}`);
    };
    if (job.sound) {
      run(job.sound.args);
      self.postMessage({ sound: new Blob([FS.readFile(job.sound.output)]) });
    }
    run(job.video);
    self.postMessage({ done: true });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
