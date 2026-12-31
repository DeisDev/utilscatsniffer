<script lang="ts">
  import type { PDFDocumentProxy } from 'pdfjs-dist';
  import { t } from '../lib/i18n';
  import { drawPage, openPdf } from '../lib/pdf';
  import Icon from './Icon.svelte';

  let { file, password = '' }: { file: Blob; password?: string } = $props();
  let document = $state.raw<PDFDocumentProxy>();
  let page = $state(0);
  let holder = $state<HTMLDivElement>();
  let failed = $state(false);

  $effect(() => {
    let closed = false;
    let opened: PDFDocumentProxy | undefined;
    page = 0;
    failed = false;
    openPdf(new File([file], 'preview.pdf'), password || undefined).then(
      (loaded) => {
        opened = loaded;
        if (closed) void loaded.loadingTask.destroy();
        else document = loaded;
      },
      () => (failed = true),
    );
    return () => {
      closed = true;
      document = undefined;
      void opened?.loadingTask.destroy();
    };
  });

  $effect(() => {
    if (!document || !holder) return;
    let current = true;
    const target = holder;
    const longest = Math.min(2400, Math.max(900, target.clientWidth * 1.3) * Math.min(2, devicePixelRatio));
    drawPage(document, page, { longest }).then(
      (canvas) => {
        if (!current) return;
        canvas.role = 'img';
        canvas.ariaLabel = t('preview.pageOf', { page: page + 1, count: document?.numPages ?? 1 });
        target.replaceChildren(canvas);
      },
      () => (failed = current),
    );
    return () => (current = false);
  });
</script>

{#if failed}<p>{t('preview.none')}</p>{/if}
<div class="sunken paper" bind:this={holder} hidden={failed}></div>
{#if document && document.numPages > 1}
  <div class="toolbar pager">
    <button type="button" class="icon-button" disabled={!page} aria-label={t('preview.previous')} onclick={() => page--}><Icon name="arrow_left" /></button>
    <span role="status">{t('preview.pageOf', { page: page + 1, count: document.numPages })}</span>
    <button type="button" class="icon-button" disabled={page === document.numPages - 1} aria-label={t('preview.next')} onclick={() => page++}><Icon name="arrow_right" /></button>
  </div>
{/if}

<style>
  .paper {
    display: grid;
    place-items: center;
    min-block-size: 12rem;
    padding: .75rem;
    background: var(--line);
  }

  .paper :global(canvas) {
    display: block;
    max-inline-size: 100%;
    max-block-size: var(--view);
  }

  .pager {
    justify-content: center;
  }
</style>
