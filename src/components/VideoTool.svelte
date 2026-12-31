<script lang="ts">
  import { onMount } from 'svelte';
  import type { Range } from '../lib/audio-options';
  import { rename } from '../lib/files';
  import { t } from '../lib/i18n';
  import type { Job } from '../lib/jobs.svelte';
  import { reloadOnce } from '../lib/isolation';
  import { videos as list } from '../lib/lists';
  import { mobile } from '../lib/memory';
  import { videoFormats, videoHeights, type VideoResult } from '../lib/video-options';
  import FileJobs from './FileJobs.svelte';
  import Goal from './Goal.svelte';
  import Icon from './Icon.svelte';
  import Slider from './Slider.svelte';
  import VideoPreview from './VideoPreview.svelte';

  const id = $props.id();
  const o = $derived(list.options);
  let slow = $state(false);

  onMount(() => {
    // Only happens when the page was in use before its first reload was due.
    if (crossOriginIsolated || mobile) return;
    navigator.serviceWorker?.ready.then(() => (slow = list.jobs.length > 0 || !reloadOnce()));
  });

  const nameFor = (job: Job<VideoResult, Range>) => rename(job.file.name, job.result?.format ?? o.format);
</script>

{#if slow && o.engine !== 'fast' && o.mode !== 'copy'}
  <div class="note slow" role="status">
    <Icon name="information" />
    <span>{t('video.slow')}</span>
    <button type="button" onclick={() => location.reload()}>{t('video.reload')}</button>
  </div>
{/if}

<FileJobs
  tool="video"
  {list}
  accepts={['video', 'gif']}
  {nameFor}
  detail={({ result }) => result && t('images.dimensions', { width: result.width, height: result.height })}
  warning={({ result }) => (result?.fits ? undefined : t('options.missed'))}
>
  {#snippet preview(job)}
    <VideoPreview {job} />
  {/snippet}
  {#snippet options()}
    <fieldset>
      <legend>{t('options.format')}</legend>
      <div class="fields">
        <select bind:value={list.options.format} aria-label={t('options.format')}>
          {#each videoFormats as format (format)}<option value={format}>{t(`video.formats.${format}`)}</option>{/each}
        </select>
        <label class="check">
          <input
            type="checkbox"
            aria-describedby={o.mode === 'copy' ? `${id}-copy` : undefined}
            bind:checked={() => o.mode === 'copy', (copy) => (list.options.mode = copy ? 'copy' : 'quality')}
          />
          {t('video.copy')}
        </label>
        {#if o.mode === 'copy'}<span class="hint" id="{id}-copy">{t('video.copyHint')}</span>{/if}
      </div>
    </fieldset>

    {#if o.mode !== 'copy'}
      <fieldset>
        <legend>{t('options.compression')}</legend>
        <div class="fields">
          <Goal
            bind:mode={list.options.mode}
            bind:target={list.options.target}
            bind:mayShrink={list.options.mayShrink}
            presets={[
              { label: `${t('video.discord')} 10 ${t('options.megabytes')}`, megabytes: 10 },
              { label: `${t('video.email')} 25 ${t('options.megabytes')}`, megabytes: 25 },
            ]}
          >
            <Slider label={t('options.quality')} bind:value={list.options.quality} min={1} max={100} />
          </Goal>
          <div class="field">
            <label for="{id}-engine">{t('video.engine')}</label>
            <select id="{id}-engine" bind:value={list.options.engine} aria-describedby={o.engine === 'best' ? undefined : `${id}-engine-hint`}>
              <option value="auto">{t('video.engineAuto')}</option>
              <option value="best">{t('video.engineBest')}</option>
              <option value="fast">{t('video.engineFast')}</option>
            </select>
            {#if o.engine !== 'best'}<span class="hint" id="{id}-engine-hint">{t(o.engine === 'auto' ? 'video.engineAutoHint' : 'video.engineHint')}</span>{/if}
          </div>
        </div>
      </fieldset>

      <fieldset>
        <legend>{t('video.resolution')}</legend>
        <div class="fields">
          <select bind:value={list.options.height} aria-label={t('video.resolution')}>
            <option value={0}>{t('video.resolutionKeep')}</option>
            {#each videoHeights as height (height)}<option value={height}>{t('video.lines', { count: String(height) })}</option>{/each}
          </select>
          <div class="field">
            <label for="{id}-fps">{t('video.fps')}</label>
            <select id="{id}-fps" bind:value={list.options.fps}>
              <option value={0}>{t('video.fpsKeep')}</option>
              {#each [60, 30, 24, 15, 10] as fps (fps)}<option value={fps}>{fps}</option>{/each}
            </select>
          </div>
        </div>
      </fieldset>
    {/if}

    <fieldset>
      <legend>{t('video.sound')}</legend>
      <div class="fields">
        <select bind:value={list.options.audio} aria-label={t('video.sound')}>
          <option value="keep">{t('video.soundKeep')}</option>
          <option value="remove">{t('video.soundRemove')}</option>
        </select>
        {#if o.audio === 'keep' && o.mode !== 'copy'}
          <div class="field">
            <label for="{id}-audio">{t('audio.bitrate')}</label>
            <select id="{id}-audio" bind:value={list.options.audioBitrate}>
              {#each [320, 256, 192, 128, 96, 64] as bitrate (bitrate)}<option value={bitrate}>{t('audio.kbps', { count: bitrate })}</option>{/each}
            </select>
          </div>
        {/if}
      </div>
    </fieldset>

    <details class="panel">
      <summary>{t('options.advanced')}</summary>
      <div class="fields panel-body">
        {#if o.mode !== 'copy'}
          {#if o.engine !== 'fast'}
            <div class="field">
              <label for="{id}-effort">{t('options.effort')}</label>
              <select id="{id}-effort" bind:value={list.options.effort}>
                <option value="fast">{t('options.effortFast')}</option>
                <option value="balanced">{t('options.effortBalanced')}</option>
                <option value="small">{t('options.effortSmall')}</option>
              </select>
            </div>
          {/if}
          <div class="field">
            <label for="{id}-rotate">{t('options.rotate')}</label>
            <select id="{id}-rotate" bind:value={list.options.rotate}>
              <option value={0}>{t('options.rotateNone')}</option>
              <option value={90}>{t('options.rotateRight')}</option>
              <option value={180}>{t('options.rotateHalf')}</option>
              <option value={270}>{t('options.rotateLeft')}</option>
            </select>
          </div>
        {/if}
        <label class="check"><input type="checkbox" bind:checked={list.options.keepMetadata} aria-describedby="{id}-metadata" /> {t('video.keepMetadata')}</label>
        <span class="hint" id="{id}-metadata">{t('video.keepMetadataHint')}</span>
      </div>
    </details>
  {/snippet}
</FileJobs>

<style>
  .slow {
    margin-block-end: .75rem;
  }
</style>
