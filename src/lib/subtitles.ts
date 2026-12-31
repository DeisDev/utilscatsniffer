import { CodedError } from './rpc';

export const subtitleFormats = ['srt', 'vtt', 'ass', 'sbv', 'lrc', 'txt'] as const;
export type SubtitleFormat = (typeof subtitleFormats)[number];

export interface SubtitleOptions {
  format: SubtitleFormat;
  /** Seconds to move everything by. */
  shift: number;
  /** Playback speed the times are changed for, such as 25 / 23.976. */
  speed: number;
}

export const subtitleDefaults: SubtitleOptions = { format: 'srt', shift: 0, speed: 1 };

/** Times are in seconds. Styles are kept as simple HTML tags. */
export interface Cue {
  start: number;
  end: number;
  text: string;
}

const seconds = (text: string) => text.trim().replace(',', '.').split(':').reduce((sum, part) => sum * 60 + Number(part), 0);

function clock(value: number, digits: number, mark: string, hours = 2): string {
  const units = 10 ** digits;
  const total = Math.round(Math.max(0, value) * units);
  const whole = Math.floor(total / units);
  const pad = (n: number, width: number) => String(n).padStart(width, '0');
  return `${pad(Math.floor(whole / 3600), hours)}:${pad(Math.floor(whole / 60) % 60, 2)}:${pad(whole % 60, 2)}${mark}${pad(total % units, digits)}`;
}

/** Reads SRT, WebVTT, SBV, ASS, SSA and LRC, judged by the contents. */
export function parseSubtitles(source: string): Cue[] {
  const text = source.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
  const cues: Cue[] = [];
  if (/^\s*\[Script Info\]|^Dialogue:/im.test(text)) {
    let columns = ['Layer', 'Start', 'End', 'Style', 'Name', 'MarginL', 'MarginR', 'MarginV', 'Effect', 'Text'];
    const events = text.slice(Math.max(0, text.search(/^\[Events\]/im)));
    for (const line of events.split('\n')) {
      const [, kind, rest] = /^(Format|Dialogue):\s*(.*)$/i.exec(line) ?? [];
      if (!kind) continue;
      if (kind.toLowerCase() === 'format') {
        columns = rest!.split(',').map((name) => name.trim());
        continue;
      }
      const parts = rest!.split(',');
      const field = (name: string) => parts[columns.indexOf(name)] ?? '';
      const styled = parts.slice(columns.length - 1).join(',');
      const words = styled
        .replace(/\{([^}]*)\}/g, (_, codes: string) => (/\\p[1-9]/.test(codes) ? '\0' : [...codes.matchAll(/\\([biu])([01])/g)].map(([, tag, on]) => (on === '1' ? `<${tag}>` : `</${tag}>`)).join('')))
        .replace(/\\N|\\n/g, '\n')
        .replaceAll('\\h', ' ');
      // Drawings are made of numbers, not words.
      if (!words.includes('\0')) cues.push({ start: seconds(field('Start')), end: seconds(field('End')), text: words.trim() });
    }
  } else if (/^\[\d+:\d+(?:[.:]\d+)?\]/m.test(text)) {
    const offset = Number(/^\[offset:\s*([+-]?\d+)\]/im.exec(text)?.[1] ?? 0) / 1000;
    for (const line of text.split('\n')) {
      const times = [...line.matchAll(/\[(\d+:\d+(?:[.:]\d+)?)\]/g)];
      const words = line.replace(/\[[^\]]*\]|<\d+:\d+(?:\.\d+)?>/g, '').trim();
      for (const [, time] of times) cues.push({ start: seconds(time!.replace(/^(\d+:\d+):/, '$1.')) - offset, end: 0, text: words });
    }
    cues.sort((a, b) => a.start - b.start);
    // Lyrics only say when a line starts.
    cues.forEach((cue, i) => (cue.end = cues[i + 1]?.start ?? cue.start + 5));
    return cues.filter(({ text }) => text);
  } else {
    const time = '((?:\\d+:)?\\d+:\\d+[.,]\\d+)';
    const range = new RegExp(`^${time}(?:\\s*-->\\s*|,)${time}[^\\n]*$`);
    for (const block of text.split(/\n[ \t]*\n+/)) {
      const lines = block.split('\n');
      const at = lines.findIndex((line) => range.test(line.trim()));
      if (at < 0) continue;
      const [, start, end] = range.exec(lines[at]!.trim())!;
      const words = lines.slice(at + 1).join('\n').replace(/<(?!\/?[biu]>)[^>]*>|\{\\an?\d+\}/g, '').replaceAll('&nbsp;', ' ').trim();
      if (words) cues.push({ start: seconds(start!), end: seconds(end!), text: words });
    }
  }
  return cues.sort((a, b) => a.start - b.start);
}

export function writeSubtitles(cues: Cue[], format: SubtitleFormat): string {
  const plain = (text: string) => text.replace(/<[^>]*>/g, '');
  switch (format) {
    case 'srt':
      return cues.map(({ start, end, text }, i) => `${i + 1}\n${clock(start, 3, ',')} --> ${clock(end, 3, ',')}\n${text}\n`).join('\n');
    case 'vtt':
      return `WEBVTT\n\n${cues.map(({ start, end, text }) => `${clock(start, 3, '.')} --> ${clock(end, 3, '.')}\n${text}\n`).join('\n')}`;
    case 'sbv':
      return cues.map(({ start, end, text }) => `${clock(start, 3, '.', 1)},${clock(end, 3, '.', 1)}\n${plain(text)}\n`).join('\n');
    case 'lrc':
      return cues
        .map(({ start, text }) => {
          const total = Math.round(Math.max(0, start) * 100);
          return `[${String(Math.floor(total / 6000)).padStart(2, '0')}:${String(Math.floor(total / 100) % 60).padStart(2, '0')}.${String(total % 100).padStart(2, '0')}]${plain(text).replaceAll('\n', ' ')}\n`;
        })
        .join('');
    case 'txt':
      return `${cues.map(({ text }) => plain(text)).join('\n')}\n`;
    case 'ass': {
      const head =
        '[Script Info]\nScriptType: v4.00+\nPlayResX: 1920\nPlayResY: 1080\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,Arial,64,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,3,1,2,60,60,50,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n';
      const styled = (text: string) => text.replace(/<(\/?)([biu])>/g, (_, close, tag) => `{\\${tag}${close ? 0 : 1}}`).replaceAll('\n', '\\N');
      return head + cues.map(({ start, end, text }) => `Dialogue: 0,${clock(start, 2, '.', 1)},${clock(end, 2, '.', 1)},Default,,0,0,0,,${styled(text)}\n`).join('');
    }
  }
}

export interface SubtitleResult {
  blob: Blob;
  extension: string;
  count: number;
}

export async function readCues(source: Blob): Promise<Cue[]> {
  const bytes = await source.arrayBuffer();
  let text: string;
  try {
    text = new TextDecoder(new Uint8Array(bytes)[0] === 0xff ? 'utf-16le' : 'utf-8', { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder('windows-1252').decode(bytes);
  }
  const cues = parseSubtitles(text);
  if (!cues.length) throw new CodedError('noSubtitles');
  return cues;
}

export async function convertSubtitles(file: File, options: SubtitleOptions, isVideo: boolean, call: { signal?: AbortSignal; onProgress?: (value: number) => void; onLoading?: (loading: boolean) => void }): Promise<SubtitleResult> {
  let source: Blob = file;
  if (isVideo) {
    const { runFfmpeg } = await import('./ffmpeg');
    // SRT holds the styles that are kept anyway.
    ({ blob: source } = await runFfmpeg({ ...call, input: file, name: file.name, passes: [['-i', 'INPUT', '-map', '0:s:0', '-c:s', 'srt', 'out.srt']], output: 'out.srt' }).catch((error: unknown) => {
      call.signal?.throwIfAborted();
      throw error instanceof CodedError && error.code === 'tooLarge' ? error : new CodedError('noSubtitles', String(error));
    }));
  }
  const cues = (await readCues(source))
    .map(({ start, end, text }) => ({ start: start / options.speed + options.shift, end: end / options.speed + options.shift, text }))
    .filter(({ end }) => end > 0);
  if (!cues.length) throw new CodedError('noSubtitles');
  return { blob: new Blob([writeSubtitles(cues, options.format)], { type: 'text/plain' }), extension: options.format, count: cues.length };
}
