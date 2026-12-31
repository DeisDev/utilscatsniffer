<script lang="ts">
  import { rename } from '../lib/files';
  import { t } from '../lib/i18n';
  import type { Job } from '../lib/jobs.svelte';
  import { scans as list } from '../lib/lists';
  import { languageNames, ownLanguage, type ScanResult } from '../lib/scan-options';
  import FileJobs from './FileJobs.svelte';
  import ScanPreview from './ScanPreview.svelte';

  const id = $props.id();
  const o = $derived(list.options);

  $effect(() => {
    if (!list.options.language) list.options.language = ownLanguage();
  });

  const nameFor = (job: Job<ScanResult>) => rename(job.file.name, job.result?.extension ?? o.format);

  function detail({ result }: Job<ScanResult>) {
    if (!result) return undefined;
    const parts = [t('pdf.count', { count: result.count })];
    if (result.confidence !== undefined) parts.push(t('scans.sure', { value: Math.round(result.confidence) }));
    return parts.join(' · ');
  }
</script>

<FileJobs
  tool="scans"
  {list}
  accepts={['images', 'pdf']}
  {nameFor}
  {detail}
  warning={({ result }) => (result?.confidence !== undefined && result.confidence < 60 ? t('scans.unsure') : undefined)}
  comparable={false}
>
  {#snippet preview(job)}
    <ScanPreview {job} password={o.password} />
  {/snippet}
  {#snippet options()}
    <fieldset>
      <legend>{t('options.format')}</legend>
      <select bind:value={list.options.format} aria-label={t('options.format')}>
        <option value="txt">{t('office.formats.txt')}</option>
        <option value="pdf">{t('scans.searchable')}</option>
      </select>
    </fieldset>
    <fieldset>
      <legend>{t('scans.languages')}</legend>
      <div class="fields">
        <div class="field">
          <label for="{id}-language">{t('scans.language')}</label>
          <select id="{id}-language" bind:value={list.options.language}>
            {#each languageNames as { id: value, name } (value)}<option {value}>{name}</option>{/each}
          </select>
        </div>
        <div class="field">
          <label for="{id}-second">{t('scans.second')}</label>
          <select id="{id}-second" bind:value={list.options.second}>
            <option value="">{t('scans.none')}</option>
            {#each languageNames as { id: value, name } (value)}<option {value}>{name}</option>{/each}
          </select>
        </div>
      </div>
    </fieldset>
    <details class="panel">
      <summary>{t('options.advanced')}</summary>
      <div class="fields panel-body">
        {#if o.format === 'txt'}<label class="check"><input type="checkbox" bind:checked={list.options.joinLines} /> {t('scans.joinLines')}</label>{/if}
        <div class="field">
          <label for="{id}-password">{t('office.password')}</label>
          <input id="{id}-password" type="password" autocomplete="off" bind:value={list.options.password} />
        </div>
      </div>
    </details>
  {/snippet}
</FileJobs>
