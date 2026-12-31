<script lang="ts">
  import { rename } from '../lib/files';
  import { t } from '../lib/i18n';
  import { exifFormats, imageExtension, imageFormats, lossyFormats, opaqueFormats, type ImageResult } from '../lib/image-options';
  import type { Job } from '../lib/jobs.svelte';
  import { images as list } from '../lib/lists';
  import Compare from './Compare.svelte';
  import FileJobs from './FileJobs.svelte';
  import Goal from './Goal.svelte';
  import PhotoDetails from './PhotoDetails.svelte';
  import ResizeFields from './ResizeFields.svelte';
  import Slider from './Slider.svelte';

  let auto = $state(true);
  const id = $props.id();
  const o = $derived(list.options);
  const lossy = $derived(o.format === 'same' || lossyFormats.includes(o.format));

  /** Steam only takes JPEG, PNG and GIF. */
  function useSteamFormat(format: 'same' | 'jpeg') {
    if (!['same', 'jpeg', 'png', 'gif'].includes(o.format)) list.options.format = format;
  }

  const nameFor = (job: Job<ImageResult, undefined>) => rename(job.file.name, imageExtension(job.result?.format ?? 'png'));

  function detail({ result }: Job<ImageResult, undefined>) {
    if (!result) return undefined;
    const parts = [t('images.dimensions', { width: result.sourceWidth, height: result.sourceHeight })];
    if (result.width !== result.sourceWidth || result.height !== result.sourceHeight) {
      parts[0] += ` → ${t('images.dimensions', { width: result.width, height: result.height })}`;
    }
    if (result.frames > 1) parts.push(t('gif.frames', { count: result.frames }));
    if (result.quality && o.mode === 'size') parts.push(t('options.qualityUsed', { quality: result.quality }));
    return parts.join(' · ');
  }

  const warning = ({ result }: Job<ImageResult, undefined>) =>
    !result?.fits ? t('options.missed') : result.flattened ? t('images.animatedNote') : undefined;
</script>

<FileJobs tool="images" {list} accepts={['images', 'gif']} bind:auto {nameFor} {detail} {warning}>
  {#snippet preview(job)}
    <Compare
      name={job.file.name}
      original={job.result?.sourcePreview ?? job.file}
      result={job.result && (job.result.resultPreview ?? job.result.blob)}
      width={job.result?.width ?? 0}
      height={job.result?.height ?? 0}
    />
    <PhotoDetails file={job.file} kept={o.keepExif && (!job.result || exifFormats.includes(job.result.format))} />
  {/snippet}
  {#snippet options()}
    <fieldset>
      <legend>{t('options.format')}</legend>
      <div class="fields">
        <select bind:value={list.options.format} aria-label={t('options.format')}>
          <option value="same">{t('options.same')}</option>
          {#each imageFormats as format (format)}
            <option value={format}>{t(`images.formats.${format}`)}</option>
          {/each}
        </select>
        {#if lossy}
          <label class="check"><input type="checkbox" bind:checked={list.options.lossless} disabled={o.format === 'jpeg'} /> {t('options.lossless')}</label>
        {/if}
      </div>
    </fieldset>

    {#if lossy && (!o.lossless || o.format === 'jpeg')}
      <fieldset>
        <legend>{t('options.compression')}</legend>
        <div class="fields">
          <Goal
            bind:mode={list.options.mode}
            bind:target={list.options.target}
            bind:mayShrink={list.options.mayShrink}
            presets={[
              // Icons may be animated or see-through, which JPEG would lose.
              { label: t('options.steamIcon'), megabytes: 1, apply: () => useSteamFormat('same') },
              { label: t('options.steamScreenshot'), megabytes: 2, apply: () => useSteamFormat('jpeg') },
            ]}
          >
            {#if o.format === 'png'}
              <Slider label={t('images.colors')} bind:value={list.options.colors} min={2} max={256} />
            {:else}
              <Slider label={t('options.quality')} bind:value={list.options.quality} min={1} max={100} />
            {/if}
          </Goal>
        </div>
      </fieldset>
    {/if}

    {#if o.format === 'svg'}
      <fieldset>
        <legend>{t('images.drawing')}</legend>
        <div class="fields">
          <div class="field">
            <label for="{id}-shapes">{t('images.shapes')}</label>
            <select id="{id}-shapes" bind:value={list.options.shapes}>
              {#each ['curves', 'lines', 'pixels'] as const as shapes (shapes)}<option value={shapes}>{t(`images.shapesList.${shapes}`)}</option>{/each}
            </select>
          </div>
          <div class="field">
            <label for="{id}-inks">{t('images.colors')}</label>
            <select id="{id}-inks" bind:value={list.options.inks}>
              <option value={0}>{t('gif.colorsAuto')}</option>
              <option value={2}>{t('images.blackWhite')}</option>
              {#each [4, 8, 16, 32] as count (count)}<option value={count}>{count}</option>{/each}
            </select>
          </div>
          {#if o.shapes !== 'pixels'}<Slider label={t('images.detail')} bind:value={list.options.detail} min={1} max={100} />{/if}
          <span class="hint">{t('images.drawingHint')}</span>
        </div>
      </fieldset>
    {/if}
    {#if o.format === 'favicon'}<p class="hint">{t('images.faviconHint')}</p>{:else}<ResizeFields bind:resize={list.options.resize} />{/if}

    <details class="panel">
      <summary>{t('options.advanced')}</summary>
      <div class="fields panel-body">
        <div class="field">
          <label for="{id}-effort">{t('options.effort')}</label>
          <select id="{id}-effort" bind:value={list.options.effort}>
            <option value="fast">{t('options.effortFast')}</option>
            <option value="balanced">{t('options.effortBalanced')}</option>
            <option value="small">{t('options.effortSmall')}</option>
          </select>
        </div>
        <div class="field">
          <label for="{id}-rotate">{t('options.rotate')}</label>
          <select id="{id}-rotate" bind:value={list.options.rotate}>
            <option value={0}>{t('options.rotateNone')}</option>
            <option value={90}>{t('options.rotateRight')}</option>
            <option value={180}>{t('options.rotateHalf')}</option>
            <option value={270}>{t('options.rotateLeft')}</option>
          </select>
        </div>
        <label class="check"><input type="checkbox" bind:checked={list.options.flip} /> {t('images.flip')}</label>
        {#if o.format === 'png' || o.format === 'gif' || o.format === 'same'}
          <Slider label={t('images.dither')} bind:value={() => Math.round(o.dither * 100), (v) => (list.options.dither = v / 100)} min={0} max={100} unit="%" />
        {/if}
        {#if opaqueFormats.includes(o.format) || o.format === 'favicon' || o.format === 'same'}
          <div class="field">
            <label for="{id}-background">{t('images.background')}</label>
            <input id="{id}-background" type="color" bind:value={list.options.background} />
          </div>
        {/if}
        {#if exifFormats.includes(o.format) || o.format === 'same'}
          <label class="check"><input type="checkbox" bind:checked={list.options.keepExif} aria-describedby="{id}-exif" /> {t('images.keepExif')}</label>
          <span class="hint" id="{id}-exif">{t('images.keepExifHint')}</span>
        {/if}
      </div>
    </details>
  {/snippet}
</FileJobs>
