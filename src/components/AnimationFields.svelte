<script lang="ts">
  import { t } from '../lib/i18n';
  import type { AnimationOptions } from '../lib/image-options';
  import Goal from './Goal.svelte';
  import ResizeFields from './ResizeFields.svelte';
  import Slider from './Slider.svelte';

  /** `timed` sources bring their own frame timing that can be changed. */
  let { options = $bindable(), timed = true }: { options: AnimationOptions; timed?: boolean } = $props();
  const id = $props.id();
  // Steam does not take WebP.
  const useGif = () => (options.format = 'gif');
</script>

<fieldset>
  <legend>{t('options.format')}</legend>
  <select bind:value={options.format} aria-label={t('options.format')}>
    <option value="gif">{t('images.formats.gif')}</option>
    <option value="webp">{t('gif.webp')}</option>
  </select>
</fieldset>

<fieldset>
  <legend>{t('options.compression')}</legend>
  <div class="fields">
    <Goal
      bind:mode={options.mode}
      bind:target={options.target}
      bind:mayShrink={options.mayShrink}
      presets={[
        { label: `${t('video.discord')} 10 ${t('options.megabytes')}`, megabytes: 10 },
        { label: t('options.steamIcon'), megabytes: 1, apply: useGif },
        { label: t('options.steamScreenshot'), megabytes: 2, apply: useGif },
      ]}
    >
      <Slider label={t('options.quality')} bind:value={options.quality} min={1} max={100} />
    </Goal>
  </div>
</fieldset>

<ResizeFields bind:resize={options.resize} filters={false} />

<details class="panel">
  <summary>{t('options.advanced')}</summary>
  <div class="fields panel-body">
    {#if timed}
      <Slider label={t('gif.speed')} bind:value={options.speed} min={10} max={400} step={5} unit="%" />
      <div class="field">
        <label for="{id}-fps">{t('gif.fps')}</label>
        <select id="{id}-fps" bind:value={options.fps}>
          <option value={0}>{t('gif.fpsKeep')}</option>
          {#each [5, 8, 10, 12, 15, 20, 25] as fps (fps)}<option value={fps}>{fps}</option>{/each}
        </select>
      </div>
    {/if}
    <div class="field">
      <label for="{id}-loop">{t('gif.loop')}</label>
      <select id="{id}-loop" bind:value={options.loops}>
        <option value={0}>{t('gif.loopForever')}</option>
        <option value={-1}>{t('gif.loopOnce')}</option>
      </select>
    </div>
    <label class="check"><input type="checkbox" bind:checked={options.reverse} /> {t('gif.reverse')}</label>
    {#if options.format === 'gif'}
      <div class="field">
        <label for="{id}-colors">{t('images.colors')}</label>
        <select id="{id}-colors" bind:value={options.colors}>
          <option value={0}>{t('gif.colorsAuto')}</option>
          {#each [256, 128, 64, 32, 16, 8, 4] as colors (colors)}<option value={colors}>{colors}</option>{/each}
        </select>
      </div>
      <Slider label={t('images.dither')} bind:value={() => Math.round(options.dither * 100), (v) => (options.dither = v / 100)} min={0} max={100} unit="%" />
      <label class="check"><input type="checkbox" bind:checked={options.framePalettes} aria-describedby="{id}-palettes" /> {t('gif.framePalettes')}</label>
      <span class="hint" id="{id}-palettes">{t('gif.framePalettesHint')}</span>
    {/if}
  </div>
</details>
