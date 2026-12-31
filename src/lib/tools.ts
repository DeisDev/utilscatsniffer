import type { Tool } from './files';

/** Tools in menu order with their icons. */
export const tools: { id: Tool; icon: string }[] = [
  { id: 'images', icon: 'picture' },
  { id: 'gif', icon: 'images' },
  { id: 'audio', icon: 'sound' },
  { id: 'video', icon: 'film' },
  { id: 'pdf', icon: 'page_white_acrobat' },
  { id: 'documents', icon: 'page_white_word' },
  { id: 'slides', icon: 'page_white_powerpoint' },
  { id: 'sheets', icon: 'page_white_excel' },
  { id: 'text', icon: 'page_white_code' },
  { id: 'scans', icon: 'page_white_magnify' },
  { id: 'subtitles', icon: 'comments' },
  { id: 'fonts', icon: 'font' },
  { id: 'codes', icon: 'shading' },
  { id: 'archives', icon: 'page_white_zip' },
  { id: 'checksums', icon: 'shield' },
];
