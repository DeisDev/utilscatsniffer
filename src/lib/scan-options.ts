import { locale } from './i18n';

/** Languages by the names Tesseract uses, with those of browsers. */
export const languages = {
  eng: 'en', deu: 'de', fra: 'fr', spa: 'es', ita: 'it', por: 'pt', nld: 'nl', pol: 'pl', swe: 'sv', dan: 'da', nor: 'nb', fin: 'fi',
  ces: 'cs', hun: 'hu', ron: 'ro', ell: 'el', tur: 'tr', rus: 'ru', ukr: 'uk', ara: 'ar', heb: 'he', hin: 'hi', vie: 'vi', ind: 'id',
  jpn: 'ja', kor: 'ko', chi_sim: 'zh-Hans', chi_tra: 'zh-Hant',
} as const;
export type Language = keyof typeof languages;

const names = new Intl.DisplayNames(locale, { type: 'language' });
const order = new Intl.Collator(locale);

/** Languages in alphabetical order, under their names on this site. */
export const languageNames = (Object.keys(languages) as Language[])
  .map((id) => ({ id, name: names.of(languages[id])! }))
  .sort((a, b) => order.compare(a.name, b.name));

/** The visitor's own language, if it can be read. */
export function ownLanguage(): Language {
  for (const wanted of navigator.languages) {
    const { language, script } = new Intl.Locale(wanted).maximize();
    const code = { zh: script === 'Hant' ? 'zh-Hant' : 'zh-Hans', no: 'nb', nn: 'nb' }[language as 'zh'] ?? language;
    const found = (Object.keys(languages) as Language[]).find((id) => languages[id] === code);
    if (found) return found;
  }
  return 'eng';
}

export interface ScanOptions {
  format: 'txt' | 'pdf';
  /** Empty until the page knows the visitor's language. */
  language: Language | '';
  second: Language | '';
  /** Joins lines that only end because the paper does. */
  joinLines: boolean;
  password: string;
}

export const scanDefaults: ScanOptions = { format: 'txt', language: '', second: '', joinLines: false, password: '' };

export interface ScanResult {
  blob: Blob;
  extension: string;
  text: string;
  count: number;
  /** How sure the program is, from 0 to 100. Missing when no page had to be read. */
  confidence?: number;
}
