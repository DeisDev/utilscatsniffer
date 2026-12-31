<script lang="ts">
  import { formatNumber, locale, t, type Key } from '../lib/i18n';
  import { photoDetails, type PhotoDetails } from '../lib/photo-details';
  import Icon from './Icon.svelte';

  let { file, kept }: { file: File; kept: boolean } = $props();
  let details = $state.raw<PhotoDetails>();

  $effect(() => {
    let current = true;
    photoDetails(file).then((found) => current && (details = found), () => {});
    return () => (current = false);
  });

  const rows = $derived.by(() => {
    if (!details) return [];
    const { camera, lens, taken, exposure, aperture, sensitivity, focalLength, software, author, copyright } = details;
    const all: [Key, string | undefined][] = [
      ['images.details.taken', taken && new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeStyle: 'short' }).format(taken)],
      ['images.details.camera', camera],
      ['images.details.lens', lens],
      ['images.details.exposure', exposure ? t('images.details.exposureValue', { time: exposure < 0.4 ? `1/${formatNumber(1 / exposure)}` : formatNumber(exposure, 1) }) : undefined],
      ['images.details.aperture', aperture ? `f/${formatNumber(aperture, 1)}` : undefined],
      ['images.details.sensitivity', sensitivity ? String(sensitivity) : undefined],
      ['images.details.focalLength', focalLength ? t('images.details.millimeters', { count: Math.round(focalLength * 10) / 10 }) : undefined],
      ['images.details.software', software],
      ['images.details.author', author],
      ['images.details.copyright', copyright],
    ];
    return all.filter((row): row is [Key, string] => !!row[1]);
  });
  const place = $derived(details?.place);
  const position = $derived(place && `${place.latitude.toFixed(5)}, ${place.longitude.toFixed(5)}`);
</script>

{#if details}
  <section class="panel">
    <details open={!!place}>
      <summary>{t('images.details.title')}</summary>
      <div class="panel-body fields">
        <p class="with-unit"><Icon name={place && kept ? 'error' : 'information'} /><span>{t(kept ? 'images.details.kept' : 'images.details.removed')}</span></p>
        <dl>
          {#each rows as [key, value] (key)}<dt>{t(key)}</dt><dd>{value}</dd>{/each}
          {#if place}<dt>{t('images.details.place')}</dt><dd>{position} <a href="https://www.openstreetmap.org/?mlat={place.latitude}&mlon={place.longitude}#map=15/{place.latitude}/{place.longitude}" target="_blank" rel="noreferrer">{t('images.details.map')}</a></dd>{/if}
        </dl>
      </div>
    </details>
  </section>
{/if}

<style>
  summary {
    padding: .2rem .4rem;
  }

  dl {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    gap: .2rem 1rem;
  }

  dd {
    overflow-wrap: anywhere;
  }
</style>
