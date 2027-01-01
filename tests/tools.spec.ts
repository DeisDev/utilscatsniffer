/// <reference types="node" />
import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const fixture = (name: string) => `tests/fixtures/${name}`;

async function open(page: Page, tool: string, ...files: string[]) {
  await page.goto(`/${tool}`);
  // Tools listen for files once they are running.
  await expect(page.locator('astro-island[ssr]')).toHaveCount(0);
  if (files.length) await choose(page, ...files);
}

/** A large JPEG drawn by the browser, so no big file is kept with the tests. */
async function picture(page: Page, width: number, height: number) {
  const base64 = await page.evaluate(async ([width, height]) => {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d')!;
    for (let i = 0; i < 400; i++) {
      context.fillStyle = `hsl(${i * 37} 70% 50%)`;
      context.fillRect((i * 997) % width, (i * 613) % height, 600, 400);
    }
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg' })).arrayBuffer());
    return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''));
  }, [width, height] as const);
  return { name: 'large.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(base64, 'base64') };
}

type Upload = string | Awaited<ReturnType<typeof picture>>;
const choose = (page: Page, ...files: Upload[]) =>
  page.locator('input[type=file]:not([webkitdirectory])').first().setInputFiles(files as string[]);

async function download(page: Page, button: string | RegExp): Promise<{ name: string; path: string; bytes: Buffer<ArrayBuffer> }> {
  const target = page.getByRole('button', { name: button }).first();
  await expect(target).toBeEnabled({ timeout: 60_000 });
  const [saved] = await Promise.all([page.waitForEvent('download'), target.click()]);
  const path = await saved.path();
  return { name: saved.suggestedFilename(), path, bytes: await readFile(path) };
}

test('converts PNG to WebP under a size limit', async ({ page }) => {
  await open(page, 'images', fixture('picture.png'));
  await page.getByRole('radio', { name: 'File size' }).check();
  await page.getByLabel('Largest size').fill('0.004');
  await expect(page.locator('tbody')).toContainText('Quality');
  const { name, bytes } = await download(page, 'Save picture.webp');
  expect(name).toBe('picture.webp');
  expect(bytes.subarray(8, 12).toString()).toBe('WEBP');
  expect(bytes.length).toBeLessThanOrEqual(4000);
});

test('fits a picture into the Steam icon limit in a format Steam takes', async ({ page }) => {
  await open(page, 'images', fixture('picture.png'));
  await page.getByRole('radio', { name: 'File size' }).check();
  await page.getByRole('button', { name: 'Steam icon 1 MB' }).click();
  const { bytes } = await download(page, 'Save picture.png');
  expect(bytes.subarray(1, 4).toString()).toBe('PNG');
  expect(bytes.length).toBeLessThan(1e6);
});

test('converts a photo-sized picture to JPEG XL', async ({ page }) => {
  await open(page, 'images');
  await page.getByRole('combobox', { name: 'Format', exact: true }).selectOption('jxl');
  await choose(page, await picture(page, 5712, 3214));
  const { bytes } = await download(page, 'Save large.jxl');
  expect(bytes.subarray(0, 2).toString('hex')).toBe('ff0a');
  await expect(page.locator('img.after')).toBeVisible();
});

/** Average difference between two pictures, or infinity when their sizes differ. */
function difference(page: Page, before: Buffer, after: Buffer) {
  return page.evaluate(async (files) => {
    const [a, b] = await Promise.all(files.map(async (base64) => {
      const bitmap = await createImageBitmap(await (await fetch(`data:;base64,${base64}`)).blob());
      const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      return context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    }));
    if (a!.length !== b!.length) return Infinity;
    return a!.reduce((sum, value, i) => sum + Math.abs(value - b![i]!), 0) / a!.length;
  }, [before, after].map((file) => file.toString('base64')));
}

test('traces a picture to SVG and makes the drawing smaller', async ({ page }) => {
  await open(page, 'images', fixture('picture.png'));
  await page.getByLabel('Format').selectOption('svg');
  const traced = await download(page, 'Save picture.svg');
  expect(traced.bytes.toString()).toMatch(/^<svg|^<\?xml/);
  expect(traced.bytes.toString().match(/<path/g)!.length).toBeGreaterThan(20);
  const drawing = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"><!-- note --><rect x="0.000001" width="100.00000" height="50" fill="#ff0000"/></svg>';
  await choose(page, { name: 'box.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(drawing) });
  const small = await download(page, 'Save box.svg');
  expect(small.bytes.length).toBeLessThan(drawing.length * 0.8);
});

test('makes the icons a website needs', async ({ page }) => {
  await open(page, 'images', fixture('picture.png'));
  await page.getByLabel('Format').selectOption('favicon');
  const { bytes } = await download(page, 'Save picture.zip');
  for (const name of ['favicon.ico', 'apple-touch-icon.png', 'icon-512.png', 'site.webmanifest', 'head.html']) expect(bytes.includes(name)).toBe(true);
});

test('compresses a photo-sized PNG with and without fewer colors', async ({ page }) => {
  await open(page, 'images');
  await page.getByRole('combobox', { name: 'Format', exact: true }).selectOption('png');
  const photo = await picture(page, 3000, 2000);
  await choose(page, photo);
  const small = await download(page, 'Save large.png');
  expect(await difference(page, photo.buffer, small.bytes)).toBeLessThan(6);
  await page.getByLabel('Lossless').check();
  await expect(page.locator('tbody progress')).toHaveCount(0);
  await expect.poll(async () => difference(page, photo.buffer, (await download(page, 'Save large.png')).bytes)).toBe(0);
});

test.describe('on a phone', () => {
  test.use({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1' });

  test('refuses a picture that needs too much memory', async ({ page }) => {
    await open(page, 'images');
    await page.getByRole('combobox', { name: 'Format', exact: true }).selectOption('jxl');
    await choose(page, await picture(page, 9000, 9000));
    await expect(page.locator('tbody')).toContainText('more memory than your device can spare');
    await page.getByRole('combobox', { name: 'Format', exact: true }).selectOption('webp');
    await choose(page, fixture('picture.png'));
    await download(page, 'Save picture.webp');
  });

  test('converts video without threads', async ({ page }) => {
    const threads: string[] = [];
    page.on('request', (request) => request.url().includes('ffmpeg-core.worker') && threads.push(request.url()));
    await open(page, 'video', fixture('clip.mp4'));
    await page.getByRole('button', { name: 'Convert', exact: true }).click();
    await download(page, 'Save clip.mp4');
    expect(threads).toEqual([]);
  });
});

test('says so after the page died during a job', async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem('working', '1'));
  await open(page, 'images');
  await expect(page.locator('.note')).toContainText('ran out of memory');
});

test('converts OGG to 24-bit WAV', async ({ page }) => {
  await open(page, 'audio', fixture('tone.ogg'));
  await page.getByRole('combobox', { name: 'Format', exact: true }).selectOption('wav');
  await page.getByLabel('Bit depth', { exact: true }).selectOption('s24');
  await page.getByRole('button', { name: 'Convert', exact: true }).click();
  const { name, bytes } = await download(page, 'Save tone.wav');
  expect(name).toBe('tone.wav');
  expect(bytes.subarray(0, 4).toString()).toBe('RIFF');
  const format = bytes.indexOf('fmt ');
  expect(bytes.readUInt16LE(format + 22)).toBe(24);
});

/** A WAV file with a tone. */
function wave(seconds: number, title = ''): Buffer<ArrayBuffer> {
  const samples = 44100 * seconds;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF');
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(44100, 24);
  wav.writeUInt32LE(88200, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) wav.writeInt16LE(Math.round(12000 * Math.sin(i / 20)), 44 + i * 2);
  if (!title) return wav;
  const tag = Buffer.alloc(20 + title.length + (title.length % 2));
  tag.write('LIST');
  tag.writeUInt32LE(tag.length - 8, 4);
  tag.write('INFOINAM', 8);
  tag.writeUInt32LE(title.length, 16);
  tag.write(title, 20);
  wav.writeUInt32LE(wav.length - 8 + tag.length, 4);
  return Buffer.concat([wav, tag]);
}

for (const format of ['mp3', 'ogg'])
  test(`writes a long ${format} file in pieces that fit together`, async ({ page }) => {
    await open(page, 'audio');
    await choose(page, { name: 'long.wav', mimeType: 'audio/wav', buffer: wave(40) });
    await page.getByRole('combobox', { name: 'Format', exact: true }).selectOption(format);
    await page.getByRole('button', { name: 'Convert', exact: true }).click();
    const { bytes } = await download(page, `Save long.${format}`);
    const { length, worst } = await page.evaluate(async (base64) => {
      const file = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const sound = (await new OfflineAudioContext(1, 1, 44100).decodeAudioData(file.buffer)).getChannelData(0);
      let worst = 0;
      for (let i = 4410; i < sound.length - 4410; i++) worst = Math.max(worst, Math.abs(sound[i]! - (12000 / 32768) * Math.sin(i / 20)));
      return { length: sound.length, worst };
    }, bytes.toString('base64'));
    expect(length).toBe(44100 * 40);
    expect(worst).toBeLessThan(0.02);
  });

test('keeps the title of a song', async ({ page }) => {
  await open(page, 'audio');
  await choose(page, { name: 'song.wav', mimeType: 'audio/wav', buffer: wave(3, 'Song of the cat') });
  for (const format of ['mp3', 'flac', 'opus', 'm4a', 'wav']) {
    await page.getByRole('combobox', { name: 'Format', exact: true }).selectOption(format);
    await page.getByRole('button', { name: 'Convert', exact: true }).click();
    const { bytes } = await download(page, `Save song.${format}`);
    const text = bytes.toString('latin1').replaceAll('\0', '');
    expect(text, format).toContain('Song of the cat');
    const length = await page.evaluate(async (base64) => {
      const file = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      return (await new OfflineAudioContext(1, 1, 44100).decodeAudioData(file.buffer)).duration;
    }, bytes.toString('base64'));
    expect(length, format).toBeCloseTo(3, 0);
  }
});

test('converts video with threads', async ({ page }) => {
  await open(page, 'video', fixture('clip.mp4'));
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  await page.getByRole('button', { name: 'Convert', exact: true }).click();
  const { bytes } = await download(page, 'Save clip.mp4');
  expect(bytes.subarray(4, 8).toString()).toBe('ftyp');
});

async function unlocks(page: Page) {
  const password = page.getByRole('dialog').getByLabel('Password');
  await password.fill('dog');
  await password.press('Enter');
  await expect(page.getByRole('dialog')).toContainText('That password is wrong.');
  await password.fill('cat');
  await password.press('Enter');
  const { bytes } = await download(page, /^Save .*tone\.ogg$/);
  expect(bytes.equals(await readFile(fixture('tone.ogg')))).toBe(true);
}

for (const format of ['zip', '7z']) {
  test(`makes and opens a ${format} archive with a password`, async ({ page }) => {
    await open(page, 'archives', fixture('picture.png'), fixture('tone.ogg'));
    await page.getByRole('combobox', { name: 'Format' }).selectOption(format);
    await page.getByLabel('Password (optional)').fill('cat');
    const archive = await download(page, 'Create archive');
    expect(archive.name).toBe(`archive.${format}`);

    await page.getByRole('tab', { name: 'Open' }).click();
    await page
      .locator('input[type=file]')
      .first()
      .setInputFiles({ name: archive.name, mimeType: 'application/octet-stream', buffer: archive.bytes });
    await unlocks(page);
  });
}

for (const format of ['zip', '7z', 'tar.gz', 'tar.xz']) {
  test(`unpacks a ${format} archive it made`, async ({ page }) => {
    // Several blocks, so they are compressed side by side.
    const lines = Buffer.from(Array.from({ length: 1_200_000 }, (_, i) => `line ${i * 7919}\n`).join(''));
    const text = { name: 'lines.txt', mimeType: 'text/plain', buffer: lines };
    await open(page, 'archives');
    await choose(page, text, { name: 'empty.txt', mimeType: 'text/plain', buffer: Buffer.alloc(0) });
    await page.getByRole('combobox', { name: 'Format' }).selectOption(format);
    const archive = await download(page, 'Create archive');
    await page.getByRole('tab', { name: 'Open' }).click();
    await choose(page, { name: archive.name, mimeType: 'application/octet-stream', buffer: archive.bytes });
    const { bytes } = await download(page, /^Save .*lines\.txt$/);
    expect(bytes.equals(lines)).toBe(true);
    expect((await download(page, 'Save everything as ZIP')).bytes.length).toBeGreaterThan(lines.length);
  });
}

test('opens a RAR archive with a password', async ({ page }) => {
  await open(page, 'archives');
  await page.getByRole('tab', { name: 'Open' }).click();
  await choose(page, fixture('locked.rar'));
  await unlocks(page);
});

test('makes a PDF from a picture', async ({ page }) => {
  await open(page, 'pdf', fixture('picture.png'));
  const { bytes } = await download(page, 'Save as one PDF');
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
});

test('converts Word documents', async ({ page }) => {
  await open(page, 'documents', fixture('letter.docx'));
  const format = page.getByRole('combobox', { name: 'Format' });
  await format.selectOption('md');
  await page.getByRole('button', { name: 'Convert', exact: true }).click();
  const text = (await download(page, 'Save letter.md')).bytes.toString();
  expect(text).toContain('# Cat facts');
  expect(text).toContain('Cats **sleep** a lot.');
  expect(text).toContain('| A | B |');

  await format.selectOption('pdf');
  await page.getByRole('button', { name: 'Convert', exact: true }).click();
  const { bytes } = await download(page, 'Save letter.pdf');
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
});

test('converts slides with a picture', async ({ page }) => {
  await open(page, 'slides', fixture('talk.pptx'));
  const format = page.getByRole('combobox', { name: 'Format' });
  await page.getByRole('button', { name: 'Convert', exact: true }).click();
  await download(page, 'Save talk.pdf');
  await format.selectOption('txt');
  await page.getByRole('button', { name: 'Convert', exact: true }).click();
  const text = (await download(page, 'Save talk.txt')).bytes.toString();
  expect(text).toContain('Cat 2');
  expect(text).toContain('Say hello');
});

test('converts CSV to Excel and back', async ({ page }) => {
  const csv = 'name;code\r\nMinka;007\r\n';
  await open(page, 'sheets');
  await choose(page, { name: 'cats.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await page.getByRole('button', { name: 'Convert', exact: true }).click();
  const { bytes } = await download(page, 'Save cats.xlsx');
  await page.getByRole('button', { name: 'Clear list' }).click();
  await choose(page, { name: 'back.xlsx', mimeType: '', buffer: bytes });
  await page.getByRole('combobox', { name: 'Format' }).selectOption('csv');
  await page.getByLabel('Separator').selectOption(';');
  await page.getByRole('button', { name: 'Convert', exact: true }).click();
  expect((await download(page, 'Save back.csv')).bytes.toString()).toBe(`\ufeff${csv}`);
});

test('makes a QR code and reads it', async ({ page }) => {
  await page.goto('/codes');
  await expect(page.locator('astro-island[ssr]')).toHaveCount(0);
  await page.getByLabel('Text or link').fill('https://example.com/ü');
  const { bytes } = await download(page, 'Save as PNG');
  await page.getByRole('tab', { name: 'Read' }).click();
  await choose(page, { name: 'code.png', mimeType: 'image/png', buffer: bytes });
  await expect(page.locator('.results')).toContainText('https://example.com/ü');
});

test('converts a font to WOFF2 and back', async ({ page }) => {
  await open(page, 'fonts', 'public/fonts/w95fa.woff2');
  const format = page.getByRole('combobox', { name: 'Format' });
  await format.selectOption('sfnt');
  const plain = await download(page, /^Save w95fa\.(ttf|otf)$/);
  await format.selectOption('woff');
  expect((await download(page, 'Save w95fa.woff')).bytes.subarray(0, 4).toString()).toBe('wOFF');
  expect(plain.bytes.length).toBeGreaterThan(10_000);
});

test('opens the right tool from the home page and verifies a checksum', async ({ page }) => {
  await open(page, '', fixture('tone.ogg'));
  await expect(page).toHaveURL('/audio');
  await expect(page.locator('tbody')).toContainText('tone.ogg');

  await open(page, 'checksums');
  await page.getByRole('tab', { name: 'Verify' }).click();
  const sum = createHash('sha256').update(await readFile(fixture('tone.ogg'))).digest('hex');
  await page.getByLabel('Expected checksum').fill(sum);
  await choose(page, fixture('tone.ogg'));
  await expect(page.locator('.results')).toContainText('tone.ogg is identical to the original.');
});

test('remembers archive settings but not the password', async ({ page }) => {
  await open(page, 'archives');
  await page.getByLabel('Password (optional)').fill('cat');
  await page.getByLabel('Format', { exact: true }).selectOption('7z');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('archive'))).toContain('7z');
  expect(await page.evaluate(() => localStorage.getItem('archive'))).not.toContain('cat');
  await page.reload();
  await expect(page.getByLabel('Format', { exact: true })).toHaveValue('7z');
  await expect(page.getByLabel('Password (optional)')).toHaveValue('');
});

test('converts data and points at mistakes', async ({ page }) => {
  await open(page, 'text');
  await page.getByLabel('To', { exact: true }).selectOption('yaml');
  await page.getByRole('textbox', { name: 'Your data' }).fill('{"name": "cat", "id": 12345678901234567890, "tags": ["a", "b"]}');
  await expect(page.getByRole('textbox', { name: 'Result' })).toHaveValue('name: cat\nid: 12345678901234567890\ntags:\n  - a\n  - b\n');
  await page.getByRole('textbox', { name: 'Your data' }).fill('{\n  "name": "cat",\n  oops\n}');
  await expect(page.getByRole('alert')).toContainText('line 3');
});

test('shows what changed between two texts', async ({ page }) => {
  await open(page, 'text#compare');
  await page.getByRole('textbox', { name: 'Before' }).fill('one\ntwo\nthree');
  await page.getByRole('textbox', { name: 'After' }).fill('one\n2\nthree\nfour');
  await expect(page.getByRole('tabpanel').getByRole('status')).toHaveText('1 line removed, 2 lines added');
});

/** A picture of a few words, as a photo of a page would show them. */
async function words(page: Page, text: string) {
  const base64 = await page.evaluate(async (text) => {
    const canvas = new OffscreenCanvas(1400, 400);
    const context = canvas.getContext('2d')!;
    context.fillStyle = 'white';
    context.fillRect(0, 0, 1400, 400);
    context.fillStyle = 'black';
    context.font = '64px serif';
    context.fillText(text, 60, 200);
    const bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
    return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''));
  }, text);
  return { name: 'words.png', mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') };
}

test('reads text in a picture and makes a searchable PDF', async ({ page }) => {
  await open(page, 'scans');
  const sentence = 'The quick brown fox jumps over 42 dogs';
  await choose(page, await words(page, sentence));
  await page.getByRole('button', { name: 'Convert', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Text' })).toHaveValue(sentence, { timeout: 60_000 });
  await page.getByLabel('Format').selectOption('pdf');
  await page.getByRole('button', { name: 'Convert', exact: true }).click();
  const { bytes } = await download(page, 'Save words.pdf');
  await open(page, 'text#compare');
  await choose(page, { name: 'words.pdf', mimeType: 'application/pdf', buffer: bytes });
  await expect(page.getByRole('textbox', { name: 'Before' })).toHaveValue(/quick brown fox/);
});

test('puts text on a PDF page', async ({ page }) => {
  await open(page, 'pdf', fixture('picture.png'));
  const { path } = await download(page, 'Save as one PDF');
  await open(page, 'pdf#sign');
  await expect(page.getByRole('tab', { name: 'Fill and sign' })).toHaveAttribute('aria-selected', 'true');
  await choose(page, path);
  await page.getByRole('button', { name: 'Text', exact: true }).click();
  await page.getByRole('textbox', { name: 'Text' }).fill('Agreed by the cat');
  const { bytes } = await download(page, 'Save');
  await open(page, 'text#compare');
  await choose(page, { name: 'signed.pdf', mimeType: 'application/pdf', buffer: bytes });
  await expect(page.getByRole('textbox', { name: 'Before' })).toHaveValue(/Agreed by the cat/);
});

for (const [tool, file, format, start] of [
  ['audio', 'tone.ogg', 'wav', 'RIFF'],
  ['video', 'clip.mp4', 'mp4', 'ftyp'],
] as const) {
  test(`joins two ${tool} files`, async ({ page }) => {
    const length = () => page.locator(`${tool}`).evaluate((player: HTMLMediaElement) => player.duration);
    await open(page, tool, fixture(file));
    await expect.poll(length).toBeGreaterThan(0);
    const single = await length();
    await open(page, `${tool}#join`, fixture(file), fixture(file));
    await page.getByLabel('Format').selectOption(format);
    await page.getByRole('button', { name: 'Join files' }).click();
    await expect.poll(length, { timeout: 60_000 }).toBeGreaterThan(single * 1.9);
    expect(await length()).toBeLessThan(single * 2.1);
    const { bytes } = await download(page, 'Save');
    expect(bytes.subarray(0, 12).toString('latin1')).toContain(start);
  });
}

test('records sound and converts it', async ({ page }) => {
  await open(page, 'audio#record');
  await page.getByRole('button', { name: 'Start recording' }).click();
  await expect(page.getByRole('timer')).toContainText('0:02');
  await page.getByRole('button', { name: 'Stop' }).click();
  await page.getByRole('button', { name: 'Convert or trim' }).click();
  await page.getByRole('button', { name: 'Convert', exact: true }).click();
  const { bytes } = await download(page, 'Save recording.mp3');
  expect(bytes.length).toBeGreaterThan(20_000);
});

test('writes an old video with the fast encoder', async ({ page }) => {
  await open(page, 'video', fixture('old.avi'));
  await page.locator('summary', { hasText: 'Advanced' }).click();
  await page.getByLabel('Encoder', { exact: true }).selectOption('fast');
  await page.getByRole('button', { name: 'Convert', exact: true }).click();
  const { bytes } = await download(page, 'Save old.mp4');
  const made = await page.evaluate(async (base64) => {
    const video = document.createElement('video');
    video.src = `data:video/mp4;base64,${base64}`;
    await new Promise((resolve, reject) => ((video.onloadedmetadata = resolve), (video.onerror = reject)));
    return [video.videoWidth, video.videoHeight, video.duration];
  }, bytes.toString('base64'));
  expect(made.slice(0, 2)).toEqual([320, 240]);
  expect(made[2]).toBeCloseTo(2, 0);
});

test('keeps the colors of a video', async ({ page }) => {
  await open(page, 'video', fixture('green.mp4'));
  await page.locator('summary', { hasText: 'Advanced' }).click();
  await page.getByLabel('Encoder', { exact: true }).selectOption('fast');
  await page.getByRole('button', { name: 'Convert', exact: true }).click();
  await download(page, 'Save green.mp4');
  const [red, green, blue] = await page.locator('video').last().evaluate(async (player: HTMLVideoElement) => {
    player.currentTime = 0.5;
    await new Promise((resolve) => player.addEventListener('seeked', resolve, { once: true }));
    const context = new OffscreenCanvas(1, 1).getContext('2d')!;
    context.drawImage(player, 0, 0, 1, 1);
    return context.getImageData(0, 0, 1, 1).data;
  });
  expect(red).toBeLessThan(20);
  expect(Math.abs(green! - 180)).toBeLessThan(20);
  expect(blue).toBeLessThan(20);
});

test('draws subtitles into a video', async ({ page }) => {
  await open(page, 'video', fixture('clip.mp4'));
  const bottom = () =>
    page.locator('video').last().evaluate(async (player: HTMLVideoElement) => {
      player.currentTime = 0.4;
      await new Promise((resolve) => player.addEventListener('seeked', resolve, { once: true }));
      const canvas = new OffscreenCanvas(player.videoWidth, player.videoHeight);
      const context = canvas.getContext('2d')!;
      context.drawImage(player, 0, 0);
      return [...context.getImageData(0, canvas.height * 0.8, canvas.width, canvas.height * 0.2).data];
    });
  const convert = async () => {
    await page.getByRole('button', { name: 'Convert', exact: true }).click();
    await download(page, 'Save clip.mp4');
    return bottom();
  };
  const before = await convert();
  await page.locator('input[accept*=".srt"]').setInputFiles({ name: 'words.srt', mimeType: 'text/plain', buffer: Buffer.from('1\n00:00:00,000 --> 00:00:30,000\nWWWWWWWWWW\n') });
  const after = await convert();
  expect(after.filter((value, i) => Math.abs(value - before[i]!) > 80).length).toBeGreaterThan(1000);
});
