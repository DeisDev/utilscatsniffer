/// <reference types="node" />
import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const fixture = (name: string) => `tests/fixtures/${name}`;

async function open(page: Page, tool: string, ...files: string[]) {
  await page.goto(`/${tool}`);
  // Tools listen for files once they are running.
  await expect(page.locator('astro-island[ssr]')).toHaveCount(0);
  await choose(page, ...files);
}

const choose = (page: Page, ...files: string[]) =>
  page.locator('input[type=file]:not([webkitdirectory])').first().setInputFiles(files);

async function download(page: Page, button: string | RegExp): Promise<{ name: string; path: string; bytes: Buffer }> {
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
