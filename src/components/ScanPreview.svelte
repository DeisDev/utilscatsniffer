<script lang="ts">
  import { extension } from '../lib/files';
  import { t } from '../lib/i18n';
  import type { Job } from '../lib/jobs.svelte';
  import type { ScanResult } from '../lib/scan-options';
  import PdfPages from './PdfPages.svelte';

  let { job, password }: { job: Job<ScanResult>; password: string } = $props();
  const id = $props.id();
  const isPdf = $derived(extension(job.file.name) === 'pdf');
  let url = $state('');
  let failed = $state(false);
  let copied = $state(false);

  $effect(() => {
    const address = URL.createObjectURL(job.file);
    url = address;
    return () => URL.revokeObjectURL(address);
  });

  $effect(() => {
    void job.result;
    copied = false;
  });

  async function copy() {
    await navigator.clipboard.writeText(job.result!.text);
    copied = true;
  }
</script>

<div class="pair">
  <section class="panel" aria-labelledby="{id}-original">
    <h2 id="{id}-original">{t('preview.original')}</h2>
    {#if isPdf}
      <PdfPages file={job.file} {password} />
    {:else if failed}
      <p>{t('preview.none')}</p>
    {:else if url}
      <div class="sunken paper"><img src={url} alt={job.file.name} onerror={() => (failed = true)} /></div>
    {/if}
  </section>
  <section class="panel" aria-labelledby="{id}-text">
    <div class="toolbar">
      <h2 id="{id}-text">{t('scans.text')}</h2>
      <button type="button" class="end" disabled={!job.result} onclick={copy}>{t(copied ? 'checksums.copied' : 'checksums.copy')}</button>
    </div>
    <textarea readonly spellcheck="false" aria-labelledby="{id}-text" placeholder={t('preview.waiting')} value={job.result?.text ?? ''}></textarea>
  </section>
</div>

<style>
  .pair {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(20rem, 100%), 1fr));
    gap: var(--gap);
  }

  .panel {
    display: grid;
    grid-template-rows: auto 1fr;
    gap: .4rem;
    min-inline-size: 0;
    padding: .35rem;
  }

  h2 {
    font-size: .9375rem;
  }

  .paper {
    display: grid;
    place-items: center;
    background: var(--line);
  }

  img {
    display: block;
    max-inline-size: 100%;
    max-block-size: var(--view);
  }

  textarea {
    min-block-size: 16rem;
    padding: .5rem;
    line-height: 1.4;
    resize: vertical;
  }
</style>
