<script lang="ts">
  import { rename } from '../lib/files';
  import { t } from '../lib/i18n';
  import type { Job } from '../lib/jobs.svelte';
  import { documents, sheets, slides } from '../lib/lists';
  import { officeFormats, type OfficeKind, type OfficeResult } from '../lib/office-options';
  import FileJobs from './FileJobs.svelte';
  import GoogleLink from './GoogleLink.svelte';
  import IsolationNote from './IsolationNote.svelte';
  import OfficePreview from './OfficePreview.svelte';
  import Slider from './Slider.svelte';

  let { kind }: { kind: OfficeKind } = $props();
  const id = $props.id();
  const list = $derived({ documents, slides, sheets }[kind]);
  const o = $derived(list.options);
  const hint = $derived({ same: 'office.sameHint', media: 'office.mediaHint', doc: 'office.oldHint', ppt: 'office.oldHint', xls: 'office.oldHint' }[o.format as string]);

  const nameFor = (job: Job<OfficeResult>) => rename(job.file.name, job.result?.extension ?? o.format);

  function detail({ result }: Job<OfficeResult>) {
    if (!result?.count) return undefined;
    if (o.format === 'media') return t('office.pictureCount', { count: result.count });
    return t(kind === 'documents' ? 'pdf.count' : kind === 'slides' ? 'office.slideCount' : 'office.sheetCount', { count: result.count });
  }
</script>

<IsolationNote text={t('office.reload')} busy={() => list.jobs.length > 0} />

<FileJobs tool={kind} {list} accepts={kind === 'documents' ? ['documents', 'pdf'] : [kind]} {nameFor} {detail} comparable={o.format === 'same'}>
  {#snippet extra()}
    <GoogleLink {kind} onfile={(file) => list.add([file])} />
  {/snippet}
  {#snippet preview(job)}
    <OfficePreview {job} {kind} options={o} />
  {/snippet}
  {#snippet options()}
    <fieldset>
      <legend>{t('options.format')}</legend>
      <div class="fields">
        <select bind:value={list.options.format} aria-label={t('options.format')} aria-describedby={hint ? `${id}-hint` : undefined}>
          {#each officeFormats[kind] as format (format)}<option value={format}>{t(`office.formats.${format}`)}</option>{/each}
        </select>
        {#if hint}<span class="hint" id="{id}-hint">{t(hint as 'office.sameHint')}</span>{/if}
        {#if o.format === 'csv'}
          <div class="field">
            <label for="{id}-separator">{t('office.separator')}</label>
            <select id="{id}-separator" bind:value={list.options.separator}>
              <option value=",">{t('office.comma')}</option>
              <option value=";">{t('office.semicolon')}</option>
              <option value="|">{t('office.bar')}</option>
            </select>
          </div>
        {/if}
        {#if o.format === 'pdf'}
          {#if kind === 'slides'}<label class="check"><input type="checkbox" bind:checked={list.options.notes} /> {t('office.withNotes')}</label>{/if}
          {#if kind === 'sheets'}<label class="check"><input type="checkbox" bind:checked={list.options.onePage} /> {t('office.onePage')}</label>{/if}
        {/if}
        {#if o.format === 'pictures'}
          <div class="field">
            <label for="{id}-picture">{t('pdf.pictureFormat')}</label>
            <select id="{id}-picture" bind:value={list.options.picture}>
              <option value="png">{t('images.formats.png')}</option>
              <option value="jpeg">{t('images.formats.jpeg')}</option>
            </select>
          </div>
          <div class="field">
            <label for="{id}-dpi">{t('pdf.dpi')}</label>
            <select id="{id}-dpi" bind:value={list.options.dpi}>
              {#each [72, 100, 150, 200, 300] as value (value)}<option {value}>{t('pdf.dpiValue', { count: value })}</option>{/each}
            </select>
          </div>
        {/if}
        {#if o.format === 'pdf' || o.format === 'same' || (o.format === 'pictures' && o.picture === 'jpeg')}
          <Slider label={t('office.pictureQuality')} bind:value={list.options.quality} min={1} max={100} />
        {/if}
        {#if o.format === 'same'}
          <div class="field">
            <label for="{id}-longest">{t('office.longest')}</label>
            <select id="{id}-longest" bind:value={list.options.longest}>
              {#each [3840, 2560, 1920, 1280, 960] as value (value)}<option {value}>{t('office.pixels', { count: value })}</option>{/each}
            </select>
          </div>
        {/if}
      </div>
    </fieldset>
    <details class="panel">
      <summary>{t('options.advanced')}</summary>
      <div class="fields panel-body">
        <div class="field">
          <label for="{id}-password">{t('office.password')}</label>
          <input id="{id}-password" type="password" autocomplete="off" bind:value={list.options.password} />
        </div>
        {#if o.format === 'pdf'}
          <label class="check"><input type="checkbox" bind:checked={list.options.archive} aria-describedby="{id}-archive" /> {t('office.archive')}</label>
          <span class="hint" id="{id}-archive">{t('office.archiveHint')}</span>
        {/if}
      </div>
    </details>
  {/snippet}
</FileJobs>
