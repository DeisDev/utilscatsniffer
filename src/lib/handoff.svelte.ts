import { navigate } from 'astro:transitions/client';
import type { Tool } from './files';

let waiting: { tool: Tool; files: File[] } | undefined;

/** Opens another tool with these files. Works because page changes keep the script alive. */
export function sendTo(tool: Tool, files: File[], hash = '') {
  waiting = { tool, files };
  void navigate(`/${tool}${hash}`);
}

export function receive(tool: Tool): File[] {
  if (waiting?.tool !== tool) return [];
  const { files } = waiting;
  waiting = undefined;
  return files;
}
