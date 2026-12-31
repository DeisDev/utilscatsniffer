<script lang="ts">
  import { readHtml, readsAsHtml, writeHtml } from '../lib/documents';
  import { extension } from '../lib/files';
  import { t } from '../lib/i18n';
  import { explain, type Job } from '../lib/jobs.svelte';
  import { localCopy, previewPdf, previewSheet } from '../lib/office';
  import type { OfficeKind, OfficeOptions, OfficeResult } from '../lib/office-options';
  import type { SheetPreview } from '../workers/sheets.worker';
  import PdfPages from './PdfPages.svelte';

  let { job, kind, options }: { job: Job<OfficeResult>; kind: OfficeKind; options: OfficeOptions } = $props();
  const id = $props.id();

  let pdf = $state.raw<Blob>();
  let page = $state('');
  let table = $state.raw<SheetPreview>();
  let sheet = $state(0);
  let busy = $state(false);
  let error = $state('');

  const ending = $derived(extension(job.file.name));
  const result = $derived(job.result);
  const isText = $derived(!!result && /^(txt|md|csv|tsv|json)$/.test(result.extension));
  const text = $derived(isText ? result!.blob.slice(0, 50_000).text() : undefined);
  const password = $derived(options.password);

  $effect(() => {
    if (kind !== 'sheets') return;
    const wanted = sheet;
    let current = true;
    localCopy(job.file)
      .then((file) => previewSheet(file, password, wanted, {}))
      .then((read) => current && ([table, error] = [read, '']), (reason) => current && (error = explain(reason)));
    return () => (current = false);
  });

  $effect(() => {
    // Without layout, so it needs no big download.
    if (kind !== 'documents' || !readsAsHtml(ending) || ending === 'pdf') return;
    let current = true;
    readHtml(job.file, ending, '').then((source) => current && (page = writeHtml(source, job.file.name)), () => {});
    return () => (current = false);
  });

  async function show() {
    busy = true;
    error = '';
    try {
      pdf = await previewPdf(await localCopy(job.file), kind, options, {});
    } catch (reason) {
      error = explain(reason);
    } finally {
      busy = false;
    }
  }

  /** Nothing in the document may run or load anything. */
  const guard = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'">';
</script>

<section class="panel" aria-labelledby="{id}-title">
  <h2 id="{id}-title">{t(result?.extension === 'pdf' || isText ? 'preview.result' : 'preview.original')}</h2>
  {#if error}<p role="alert">{error}</p>{/if}
  {#if result?.extension === 'pdf'}
    <PdfPages file={result.blob} />
  {:else if text}
    {#await text then shown}<pre class="sunken">{shown}</pre>{/await}
  {:else if ending === 'pdf'}
    <PdfPages file={job.file} {password} />
  {:else if pdf}
    <PdfPages file={pdf} />
  {:else if table}
    {#if table.names.length > 1}
      <select aria-label={t('office.sheet')} bind:value={sheet}>
        {#each table.names as name, i (i)}<option value={i}>{name}</option>{/each}
      </select>
    {/if}
    <div class="list">
      <table>
        <caption class="visually-hidden">{table.names[sheet]}</caption>
        <tbody>
          {#each table.rows as row, i (i)}<tr>{#each row as cell, x (x)}<td>{cell}</td>{/each}</tr>{/each}
        </tbody>
      </table>
    </div>
    {#if table.total > table.rows.length}<p class="hint">{t('office.firstRows', { count: table.rows.length })}</p>{/if}
  {:else if page}
    <iframe class="sunken" sandbox="" title={job.file.name} srcdoc={page.replace('<head>', `<head>${guard}`)}></iframe>
    <div class="toolbar"><button type="button" disabled={busy} onclick={show}>{t(busy ? 'files.loading' : 'office.showLayout')}</button></div>
  {:else if kind !== 'sheets'}
    <div class="toolbar"><button type="button" disabled={busy} onclick={show}>{t(busy ? 'files.loading' : 'office.showPreview')}</button></div>
  {/if}
</section>

<style>
  .panel {
    display: grid;
    gap: .4rem;
    padding: .35rem;
  }

  h2 {
    font-size: .9375rem;
  }

  iframe {
    inline-size: 100%;
    block-size: calc(var(--view) * .8);
    border: 0;
  }

  pre {
    overflow: auto;
    max-block-size: calc(var(--view) * .8);
    margin: 0;
    padding: .5rem;
    font: .8125rem/1.4 var(--mono);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .list {
    max-block-size: calc(var(--view) * .8);
  }

  td {
    max-inline-size: 20rem;
    overflow: hidden;
    border: 1px solid var(--silver);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
