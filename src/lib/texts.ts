import type { DataWorker } from '../workers/data.worker';
import type { CompareOptions } from './compare';
import type { DataOptions } from './data-options';
import { extension } from './files';
import { mobile } from './memory';
import { Pool, type CallOptions } from './rpc';

const pool = new Pool<DataWorker>(() => new Worker(new URL('../workers/data.worker.ts', import.meta.url), { type: 'module' }), mobile ? 1 : 2);

export const convertData = (source: Blob, ending: string, options: DataOptions, call: CallOptions) => pool.call('convert', [source, ending, options], call);
export const compareTexts = (before: string, after: string, options: CompareOptions, call: CallOptions) => pool.call('compare', [before, after, options], call);

/** Text of any file that holds some, including Word files and PDFs. */
export async function textOf(file: File): Promise<string> {
  const ending = extension(file.name);
  const { readHtml, readsAsHtml, readText } = await import('./documents');
  if (!readsAsHtml(ending) || /^(md|markdown|txt|text|html?|xhtml)$/.test(ending)) return readText(file);
  const { toText } = await import('./html-text');
  return toText((await readHtml(file, ending, '')).body);
}
