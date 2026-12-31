<script lang="ts">
  import { rename } from '../lib/files';
  import { t } from '../lib/i18n';
  import type { Job } from '../lib/jobs.svelte';
  import { subtitles as list } from '../lib/lists';
  import { subtitleFormats, type SubtitleResult } from '../lib/subtitles';
  import FileJobs from './FileJobs.svelte';
  import TextPreview from './TextPreview.svelte';

  const id = $props.id();
  let auto = $state(true);
  const speeds = [
    ['1', 'keep'],
    [String(25 / 23.976), 'filmToPal'],
    [String(23.976 / 25), 'palToFilm'],
    [String(29.97 / 23.976), 'filmToNtsc'],
    [String(23.976 / 29.97), 'ntscToFilm'],
  ] as const;

  const nameFor = (job: Job<SubtitleResult>) => rename(job.file.name, job.result?.extension ?? list.options.format);
</script>

<FileJobs tool="subtitles" {list} accepts={['subtitles', 'video']} bind:auto {nameFor} comparable={false} detail={({ result }) => result && t('subtitles.count', { count: result.count })}>
  {#snippet preview(job)}<TextPreview blob={job.result?.blob} />{/snippet}
  {#snippet options()}
    <fieldset>
      <legend>{t('options.format')}</legend>
      <div class="fields">
        <select bind:value={list.options.format} aria-label={t('options.format')} aria-describedby="{id}-video">
          {#each subtitleFormats as format (format)}<option value={format}>{t(`subtitles.formats.${format}`)}</option>{/each}
        </select>
        <span class="hint" id="{id}-video">{t('subtitles.videoHint')}</span>
      </div>
    </fieldset>
    <fieldset>
      <legend>{t('subtitles.timing')}</legend>
      <div class="fields">
        <div class="field">
          <label for="{id}-shift">{t('subtitles.shift')}</label>
          <input id="{id}-shift" type="number" step="0.1" value={list.options.shift} oninput={({ currentTarget }) => { if (Number.isFinite(currentTarget.valueAsNumber)) list.options.shift = currentTarget.valueAsNumber; }} aria-describedby="{id}-shift-hint" />
          <span class="hint" id="{id}-shift-hint">{t('subtitles.shiftHint')}</span>
        </div>
        <div class="field">
          <label for="{id}-speed">{t('subtitles.speed')}</label>
          <select id="{id}-speed" bind:value={() => String(list.options.speed), (value) => (list.options.speed = Number(value))}>
            {#each speeds as [value, name] (name)}<option {value}>{t(`subtitles.speeds.${name}`)}</option>{/each}
          </select>
        </div>
      </div>
    </fieldset>
  {/snippet}
</FileJobs>
