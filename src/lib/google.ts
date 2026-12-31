import type { OfficeKind } from './office-options';
import { CodedError } from './rpc';

const kinds = {
  document: { tool: 'documents', extension: 'docx', format: 'docx' },
  presentation: { tool: 'slides', extension: 'pptx', format: 'pptx' },
  spreadsheets: { tool: 'sheets', extension: 'xlsx', format: 'xlsx' },
} as const satisfies Record<string, { tool: OfficeKind; extension: string; format: string }>;

export interface GoogleLink {
  tool: OfficeKind;
  /** Where Google hands out the file as an Office file. */
  url: string;
  extension: string;
}

/** Understands links to Google Docs, Slides and Sheets. */
export function parseGoogle(text: string): GoogleLink | undefined {
  const match = /docs\.google\.com\/(document|presentation|spreadsheets)\/(?:u\/\d+\/)?d\/(?!e\/)([\w-]{10,})/.exec(text);
  if (!match) return undefined;
  const type = match[1] as keyof typeof kinds;
  return linkTo(type, match[2]!);
}

function linkTo(type: keyof typeof kinds, id: string): GoogleLink {
  const { tool, extension, format } = kinds[type];
  return { tool, extension, url: `https://docs.google.com/${type}/d/${id}/export?format=${format}` };
}

/** Downloads a file that anyone with the link can open. The browser asks Google directly. */
export async function fetchGoogle({ url, extension }: GoogleLink, signal?: AbortSignal): Promise<File> {
  let response: Response;
  try {
    response = await fetch(url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
  } catch {
    signal?.throwIfAborted();
    // A private file sends the browser to a sign-in page, which other sites may not read.
    throw new CodedError(navigator.onLine ? 'googlePrivate' : 'download');
  }
  if (!response.ok || response.headers.get('content-type')?.startsWith('text/html')) throw new CodedError('googlePrivate', String(response.status));
  const header = response.headers.get('content-disposition') ?? '';
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(header)?.[1];
  const name = encoded ? decodeURIComponent(encoded) : /filename="([^"]+)"/.exec(header)?.[1];
  return new File([await response.blob()], name ?? `Google.${extension}`);
}

/** Google Drive keeps small files on the computer that only hold a link. */
export async function readShortcut(file: File): Promise<GoogleLink | undefined> {
  const type = { gdoc: 'document', gslides: 'presentation', gsheet: 'spreadsheets' }[file.name.split('.').pop()!.toLowerCase()] as keyof typeof kinds | undefined;
  if (!type) return undefined;
  const text = await file.text();
  const link = parseGoogle(text);
  if (link) return link;
  const id = /"(?:doc_id|resource_id)"\s*:\s*"(?:\w+:)?([\w-]{10,})"/.exec(text)?.[1];
  return id ? linkTo(type, id) : undefined;
}
