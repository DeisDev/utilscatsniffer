export const dataFormats = ['json', 'yaml', 'toml', 'xml', 'csv', 'jsonl'] as const;
export type DataFormat = (typeof dataFormats)[number];

export interface DataOptions {
  from: DataFormat | 'auto';
  to: DataFormat;
  /** Spaces per level, `tab`, or 0 to put everything on one line. */
  indent: 2 | 4 | 'tab' | 0;
  sort: boolean;
}

export const dataDefaults: DataOptions = { from: 'auto', to: 'json', indent: 2, sort: false };

/** Formats whose files can be written on one line. */
export const compactable: readonly DataFormat[] = ['json', 'xml'];
/** Formats where indentation shows. */
export const indentable: readonly DataFormat[] = ['json', 'yaml', 'xml'];
