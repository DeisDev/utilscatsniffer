import type { Tool } from './files';

/** Tools in menu order with their icons. */
export const tools: { id: Tool; icon: string }[] = [
  { id: 'images', icon: 'picture' },
  { id: 'gif', icon: 'images' },
  { id: 'audio', icon: 'sound' },
  { id: 'video', icon: 'film' },
  { id: 'pdf', icon: 'page_white_acrobat' },
  { id: 'archives', icon: 'page_white_zip' },
  { id: 'checksums', icon: 'shield' },
];
