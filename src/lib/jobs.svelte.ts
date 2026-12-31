import { has, t } from './i18n';
import { CodedError } from './rpc';

export interface JobCall {
  signal: AbortSignal;
  onProgress: (value: number) => void;
  onLoading: (loading: boolean) => void;
}

export function explain(error: unknown): string {
  const key = `errors.${error instanceof CodedError ? error.code : ''}`;
  if (error instanceof CodedError && has(key)) return t(key);
  const detail = error instanceof Error ? error.message : String(error);
  if (/out of memory|allocation failed|memory access/i.test(detail)) return t('errors.memory');
  return t('errors.unknown', { detail });
}

export class Job<R, E = undefined> {
  readonly id = Math.random().toString(36).slice(2);
  status = $state<'waiting' | 'queued' | 'working' | 'done' | 'error'>('waiting');
  progress = $state(0);
  loading = $state(false);
  result = $state.raw<R>();
  error = $state('');
  /** Settings the result was made with. */
  key = $state('');
  extra = $state() as E;
  controller?: AbortController;

  constructor(
    readonly file: File,
    extra: E,
  ) {
    this.extra = extra;
  }
}

/** Files with their results. Lives outside components, so it survives page changes. */
export class JobList<R extends { blob: Blob }, O extends object, E = undefined> {
  jobs = $state<Job<R, E>[]>([]);
  selectedId = $state('');
  options = $state() as O;
  selected = $derived(this.jobs.find((job) => job.id === this.selectedId));
  done = $derived(this.jobs.filter((job) => job.status === 'done').length);
  busy = $derived(this.jobs.some((job) => job.status === 'working' || job.status === 'queued'));

  #restored = false;

  constructor(
    private readonly storageKey: string,
    private readonly defaults: O,
    private readonly run: (job: Job<R, E>, options: O, call: JobCall, extra: E) => Promise<R>,
    private readonly extra: () => E = () => undefined as E,
  ) {
    this.options = structuredClone(defaults);
  }

  /** Brings back the settings of the last visit. Runs after hydration. */
  restore() {
    if (this.#restored) return;
    this.#restored = true;
    try {
      const saved = JSON.parse(localStorage.getItem(this.storageKey) ?? '{}');
      this.options = { ...structuredClone(this.defaults), ...saved };
    } catch {
      localStorage.removeItem(this.storageKey);
    }
  }

  /** Passwords are never written down. */
  remember() {
    localStorage.setItem(this.storageKey, JSON.stringify(this.options, (name, value) => (name === 'password' ? undefined : value)));
  }

  reset() {
    this.options = structuredClone(this.defaults);
  }

  keyFor(job: Job<R, E>): string {
    return JSON.stringify([this.options, job.extra]);
  }

  outdated(job: Job<R, E>): boolean {
    return job.status === 'done' && job.key !== this.keyFor(job);
  }

  add(files: File[]) {
    const added = files.map((file) => new Job<R, E>(file, this.extra()));
    this.jobs.push(...added);
    if (!this.selected && added[0]) this.selectedId = added[0].id;
  }

  remove(job: Job<R, E>) {
    job.controller?.abort();
    const index = this.jobs.findIndex((other) => other.id === job.id);
    this.jobs.splice(index, 1);
    if (this.selectedId === job.id) this.selectedId = (this.jobs[index] ?? this.jobs[index - 1])?.id ?? '';
  }

  clear() {
    this.stop();
    this.jobs = [];
    this.selectedId = '';
  }

  stop() {
    for (const job of this.jobs) job.controller?.abort();
  }

  /** Converts everything without a current result, the selected file first. */
  convert() {
    const pending = this.jobs.filter((job) => job.key !== this.keyFor(job));
    pending.sort((a, b) => Number(b.id === this.selectedId) - Number(a.id === this.selectedId));
    for (const job of pending) void this.#start(job);
  }

  async #start(job: Job<R, E>) {
    job.controller?.abort();
    const controller = new AbortController();
    job.controller = controller;
    job.key = this.keyFor(job);
    job.status = 'queued';
    job.progress = 0;
    job.error = '';
    const current = () => job.controller === controller;
    try {
      const options = $state.snapshot(this.options) as O;
      const result = await this.run(job, options, {
        signal: controller.signal,
        onProgress: (value) => {
          if (!current()) return;
          job.status = 'working';
          job.progress = value;
        },
        onLoading: (loading) => {
          if (current()) job.loading = loading;
        },
      }, $state.snapshot(job.extra) as E);
      if (!current()) return;
      job.result = result;
      job.status = 'done';
    } catch (error) {
      if (!current()) return;
      if (controller.signal.aborted) {
        job.status = 'waiting';
        job.key = '';
        job.result = undefined;
      } else {
        job.status = 'error';
        job.error = explain(error);
      }
    } finally {
      if (current()) job.loading = false;
    }
  }
}
