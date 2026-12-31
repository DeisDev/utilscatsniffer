export type OfficeKind = 'documents' | 'slides' | 'sheets';

export const officeFormats = {
  documents: ['pdf', 'docx', 'odt', 'doc', 'rtf', 'txt', 'md', 'html', 'epub', 'pictures', 'media', 'same'],
  slides: ['pdf', 'pptx', 'odp', 'ppt', 'pictures', 'txt', 'media', 'same'],
  sheets: ['xlsx', 'csv', 'tsv', 'pdf', 'ods', 'xls', 'json', 'html', 'md', 'same'],
} as const;
export type OfficeFormat = (typeof officeFormats)[OfficeKind][number];

export interface OfficeOptions {
  format: OfficeFormat;
  /** Opens locked files. */
  password: string;
  /** Quality of pictures inside PDFs and smaller copies. */
  quality: number;
  /** Longest side of pictures in smaller copies, in pixels. */
  longest: number;
  /** Written for keeping documents for a long time. */
  archive: boolean;
  /** Adds pages with the speaker's notes. */
  notes: boolean;
  /** Fits every sheet onto one page. */
  onePage: boolean;
  separator: ',' | ';' | '|';
  picture: 'png' | 'jpeg';
  dpi: number;
}

export const officeDefaults = (format: OfficeFormat): OfficeOptions => ({
  format,
  password: '',
  quality: 85,
  longest: 1920,
  archive: false,
  notes: false,
  onePage: false,
  separator: ',',
  picture: 'png',
  dpi: 150,
});

export interface OfficeResult {
  blob: Blob;
  extension: string;
  /** Added to the name of the original. */
  suffix?: string;
  /** Pages, slides, sheets or pictures. */
  count?: number;
}
