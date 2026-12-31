export function extension(name: string): string {
  const match = /\.([^./\\]+)$/.exec(name);
  return match ? match[1]!.toLowerCase() : '';
}

export function rename(name: string, newExtension: string, suffix = ''): string {
  return `${name.replace(/\.[^./\\]+$/, '')}${suffix}.${newExtension}`;
}

export function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  // The download needs the address for a moment after the click.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export interface NamedBlob {
  name: string;
  blob: Blob;
}

/** Adds (2), (3)… to names already taken. */
export function unique(name: string, used: Set<string>): string {
  let candidate = name;
  for (let i = 2; used.has(candidate.toLowerCase()); i++) {
    candidate = name.replace(/(\.[^./\\]+)?$/, (ext) => ` (${i})${ext}`);
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

export type Tool = 'images' | 'gif' | 'audio' | 'video' | 'pdf' | 'documents' | 'slides' | 'sheets' | 'scans' | 'text' | 'subtitles' | 'fonts' | 'codes' | 'archives' | 'checksums';

const extensions: Partial<Record<Tool, string>> = {
  images: 'png apng jpg jpeg jfif jpe webp avif heic heif jxl svg bmp dib ico tif tiff tga qoi pnm pbm pgm ppm pam hdr exr dds ff',
  gif: 'gif',
  audio: 'mp3 wav wave ogg oga opus flac m4a m4b aac aif aiff aifc caf wma amr ac3 eac3 dts ape wv tta mka mp2 mp1 weba au ra spx alac',
  video: 'mp4 m4v mov webm mkv avi wmv flv mpg mpeg ts m2ts mts 3gp 3g2 ogv vob asf mxf f4v divx',
  pdf: 'pdf',
  documents: 'docx docm dotx dotm doc dot odt ott fodt rtf txt text md markdown html htm xhtml epub wps gdoc',
  slides: 'pptx pptm ppsx ppsm potx potm ppt pps pot odp otp fodp gslides',
  // Before the sheets, which also take JSON.
  text: 'json jsonl ndjson yaml yml toml xml',
  sheets: 'xlsx xlsm xltx xltm xlsb xls xlt ods ots fods csv tsv tab json gsheet',
  subtitles: 'srt vtt ass ssa sbv lrc',
  fonts: 'ttf otf woff woff2',
  archives: 'zip 7z rar tar gz tgz bz2 tbz tbz2 xz txz zst lzma cab iso jar apk cbz cbr cpio deb rpm xpi vsix nupkg',
  checksums: 'md5 sha1 sha224 sha256 sha384 sha512 sha3 blake2 b2sum blake3 b3sum xxh64 sfv crc32 sum',
};

const lists = (tool: Tool, ext: string) => !!ext && ` ${extensions[tool] ?? ''} `.includes(` ${ext} `);

/** The tool that opens a file, judged by its name and then by its type. */
export function toolFor(file: File): Tool | undefined {
  const ext = extension(file.name);
  for (const tool of Object.keys(extensions) as Tool[]) if (lists(tool, ext)) return tool;
  if (file.type === 'image/gif') return 'gif';
  if (file.type === 'application/pdf') return 'pdf';
  const kind = file.type.split('/')[0];
  if (kind === 'image') return 'images';
  return kind === 'audio' || kind === 'video' ? kind : undefined;
}

/** Whether one of these tools opens the file. Several tools share some kinds. */
export const belongs = (file: File, tools: Tool[]) => tools.some((tool) => lists(tool, extension(file.name)));

/** Value for a file input's `accept`. */
export function accept(...tools: Tool[]): string {
  return tools.flatMap((tool) => (extensions[tool]?.split(' ') ?? []).map((ext) => `.${ext}`)).join(',');
}

/** Files from a drop or paste, including the contents of dropped folders. */
export async function filesFrom(data: DataTransfer): Promise<File[]> {
  const entries = [...data.items]
    .filter((item) => item.kind === 'file')
    .map((item) => ({ entry: item.webkitGetAsEntry?.(), file: item.getAsFile() }));
  const files: File[] = [];
  const walk = async (entry: FileSystemEntry): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
      const path = entry.fullPath.replace(/^\//, '');
      if (path !== file.name) paths.set(file, path);
      files.push(file);
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // Browsers hand out directories in batches of 100.
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch.length) return;
      for (const child of batch) await walk(child);
    }
  };
  for (const { entry, file } of entries) {
    if (entry?.isDirectory) await walk(entry);
    else if (file) files.push(file);
  }
  return files;
}

const paths = new WeakMap<File, string>();

/** Folder path of a file that came from a folder, otherwise its name. */
export const pathOf = (file: File) => paths.get(file) ?? (file.webkitRelativePath || file.name);
