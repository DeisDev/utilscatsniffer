<script lang="ts">
  import { t } from '../lib/i18n';
  import type { ResizeOptions } from '../lib/image-options';
  import Slider from './Slider.svelte';

  let { resize = $bindable(), filters = true }: { resize: ResizeOptions; filters?: boolean } = $props();
  const id = $props.id();
</script>

<fieldset>
  <legend>{t('options.resize')}</legend>
  <div class="fields">
    <select bind:value={resize.mode} aria-label={t('options.resize')}>
      <option value="none">{t('options.resizeNone')}</option>
      <option value="percent">{t('options.resizePercent')}</option>
      <option value="fit">{t('options.resizeFit')}</option>
      <option value="exact">{t('options.resizeExact')}</option>
    </select>
    {#if resize.mode === 'percent'}
      <Slider label={t('options.percent')} bind:value={resize.percent} min={1} max={400} unit="%" />
    {:else if resize.mode !== 'none'}
      <div class="fields pair">
        <div class="field">
          <label for="{id}-width">{t('options.width')}</label>
          <input id="{id}-width" type="number" min="1" max="16383" placeholder={t('options.automatic')} bind:value={resize.width} />
        </div>
        <div class="field">
          <label for="{id}-height">{t('options.height')}</label>
          <input id="{id}-height" type="number" min="1" max="16383" placeholder={t('options.automatic')} bind:value={resize.height} />
        </div>
      </div>
      {#if resize.mode === 'fit'}
        <label class="check"><input type="checkbox" bind:checked={resize.enlarge} /> {t('options.enlarge')}</label>
      {/if}
    {/if}
    {#if filters && resize.mode !== 'none'}
      <div class="field">
        <label for="{id}-filter">{t('options.filter')}</label>
        <select id="{id}-filter" bind:value={resize.filter}>
          <option value="lanczos">{t('options.filterLanczos')}</option>
          <option value="mitchell">{t('options.filterMitchell')}</option>
          <option value="bilinear">{t('options.filterBilinear')}</option>
          <option value="nearest">{t('options.filterNearest')}</option>
        </select>
      </div>
    {/if}
  </div>
</fieldset>
