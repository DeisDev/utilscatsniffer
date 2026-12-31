<script lang="ts">
  import type { PDFDocumentProxy } from 'pdfjs-dist';
  import { onMount } from 'svelte';
  import { zip } from '../lib/archive';
  import { accept, rename, save } from '../lib/files';
  import { formatBytes, t } from '../lib/i18n';
  import { explain } from '../lib/jobs.svelte';
  import { parsePages } from '../lib/page-ranges';
  import { canvasBlob, drawPage, openPdf } from '../lib/pdf';
  import { remember } from '../lib/remember.svelte';
  import { CodedError } from '../lib/rpc';
  import FileDrop from './FileDrop.svelte';
  import Icon from './Icon.svelte';
  import PasswordDialog from './PasswordDialog.svelte';
  import Slider from './Slider.svelte';

  const id = $props.id();
  let file = $state.raw<File>();
  let document = $state.raw<PDFDocumentProxy>();
  let format = $state<'png' | 'jpeg' | 'webp'>('png');
  let dpi = $state(150);
  let quality = $state(90);
  remember('pdf-pictures', () => ({ format, dpi, quality }), (saved) => ({ format = format, dpi = dpi, quality = quality } = saved));
  let which = $state('');
  let progress = $state<number>();
  let error = $state('');
  let saved = $state('');
  let dialog: PasswordDialog;
  let stopped = false;

  const pages = $derived(document && (which.trim() ? parsePages(which, document.numPages) : [...Array(document.numPages).keys()]));

  onMount(() => () => {
    stopped = true;
    void document?.loadingTask.destroy();
  });

  async function open([chosen]: File[]) {
    if (!chosen) return;
    error = saved = '';
    let password: string | undefined;
    for (;;) {
      try {
        const opened = await openPdf(chosen, password);
        void document?.loadingTask.destroy();
        [file, document, which] = [chosen, opened, ''];
        return;
      } catch (reason) {
        if (reason instanceof CodedError && /password/i.test(reason.code)) {
          password = await dialog.ask(chosen.name, reason.code === 'wrongPassword');
          if (password !== undefined) continue;
          return;
        }
        error = explain(reason);
        return;
      }
    }
  }

  async function convert() {
    if (!document || !file || !pages) return;
    stopped = false;
    progress = 0;
    error = saved = '';
    try {
      const files = [];
      const digits = String(document.numPages).length;
      const ext = format === 'jpeg' ? 'jpg' : format;
      for (const [i, page] of pages.entries()) {
        const canvas = await drawPage(document, page, { dpi });
        const blob = await canvasBlob(canvas, `image/${format}`, quality / 100);
        files.push({ name: rename(file.name, ext, ` ${String(page + 1).padStart(digits, '0')}`), blob });
        progress = (i + 1) / pages.length;
        if (stopped) return;
      }
      const [blob, name] = files.length === 1 ? [files[0]!.blob, files[0]!.name] : [await zip(files), rename(file.name, 'zip')];
      save(blob, name);
      saved = t('archives.created', { name, size: formatBytes(blob.size) });
    } catch (reason) {
      error = explain(reason);
    } finally {
      progress = undefined;
    }
  }
</script>

<PasswordDialog bind:this={dialog} />

<div class="tool-grid">
  <div class="tool-main">
    <FileDrop onfiles={open} accept={accept('pdf')} multiple={false} label={t('files.choose')} prompt={t('files.dropHere')} empty={!document} />
    {#if error}<div class="note" role="alert"><Icon name="exclamation" /><span>{error}</span></div>{/if}
    {#if document && file}
      <p class="sunken file"><Icon name="page_white_acrobat" />{file.name}, {t('pdf.count', { count: document.numPages })}</p>
      {#if progress !== undefined}<progress value={progress} aria-label={t('files.working')}></progress>{/if}
    {/if}
    <p role="status">{saved}</p>
  </div>
  <div class="tool-options">
    <fieldset>
      <legend>{t('pdf.tabPictures')}</legend>
      <div class="fields">
        <div class="field">
          <label for="{id}-format">{t('pdf.pictureFormat')}</label>
          <select id="{id}-format" bind:value={format}>
            <option value="png">{t('images.formats.png')}</option>
            <option value="jpeg">{t('images.formats.jpeg')}</option>
            <option value="webp">{t('images.formats.webp')}</option>
          </select>
        </div>
        {#if format !== 'png'}<Slider label={t('options.quality')} bind:value={quality} min={1} max={100} />{/if}
        <div class="field">
          <label for="{id}-dpi">{t('pdf.dpi')}</label>
          <select id="{id}-dpi" bind:value={dpi}>
            {#each [72, 100, 150, 200, 300, 600] as value (value)}<option {value}>{t('pdf.dpiValue', { count: value })}</option>{/each}
          </select>
        </div>
        <div class="field">
          <label for="{id}-pages">{t('pdf.whichPages')}</label>
          <input id="{id}-pages" type="text" placeholder={t('pdf.whichAll')} autocomplete="off" bind:value={which} aria-invalid={!!document && !pages} aria-describedby="{id}-hint" />
          <span class="hint" id="{id}-hint">{document && !pages ? t('pdf.badRange') : t('pdf.whichHint')}</span>
        </div>
        {#if progress === undefined}
          <button type="button" class="primary" disabled={!pages} onclick={convert}><Icon name="disk" />{t('files.convert', { count: 1 })}</button>
        {:else}
          <button type="button" onclick={() => (stopped = true)}>{t('files.stop')}</button>
        {/if}
      </div>
    </fieldset>
  </div>
</div>

<style>
  .file {
    display: flex;
    gap: .4rem;
    padding: .5rem;
    overflow-wrap: anywhere;
  }
</style>
