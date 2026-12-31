<script lang="ts">
  import { rename } from '../lib/files';
  import { fontFormats, type FontResult } from '../lib/fonts';
  import { t } from '../lib/i18n';
  import type { Job } from '../lib/jobs.svelte';
  import { fonts as list } from '../lib/lists';
  import FileJobs from './FileJobs.svelte';
  import FontPreview from './FontPreview.svelte';

  const id = $props.id();
  let auto = $state(true);
  const nameFor = (job: Job<FontResult>) => rename(job.file.name, job.result?.extension ?? 'ttf');
</script>

<FileJobs tool="fonts" {list} accepts={['fonts']} bind:auto {nameFor}>
  {#snippet preview(job)}<FontPreview file={job.file} />{/snippet}
  {#snippet options()}
    <fieldset>
      <legend>{t('options.format')}</legend>
      <div class="fields">
        <select bind:value={list.options.format} aria-label={t('options.format')} aria-describedby="{id}-hint">
          {#each fontFormats as format (format)}<option value={format}>{t(`fonts.formats.${format}`)}</option>{/each}
        </select>
        <span class="hint" id="{id}-hint">{t(`fonts.hints.${list.options.format}`)}</span>
      </div>
    </fieldset>
  {/snippet}
</FileJobs>
