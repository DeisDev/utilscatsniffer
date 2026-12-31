<script lang="ts">
  import { t } from '../lib/i18n';

  let { file }: { file: Blob } = $props();
  const id = $props.id();
  const family = `preview-${Math.random().toString(36).slice(2)}`;
  let sample = $state(t('fonts.sample'));
  let status = $state<'loading' | 'ready' | 'failed'>('loading');

  $effect(() => {
    let face: FontFace | undefined;
    let current = true;
    status = 'loading';
    file
      .arrayBuffer()
      .then((bytes) => new FontFace(family, bytes).load())
      .then((loaded) => {
        if (!current) return;
        document.fonts.add((face = loaded));
        status = 'ready';
      })
      .catch(() => current && (status = 'failed'));
    return () => {
      current = false;
      if (face) document.fonts.delete(face);
    };
  });
</script>

<section class="panel" aria-labelledby="{id}-title">
  <h2 id="{id}-title">{t('preview.title')}</h2>
  {#if status === 'failed'}
    <p>{t('preview.none')}</p>
  {:else}
    <input type="text" bind:value={sample} aria-label={t('fonts.sampleLabel')} />
    <div class="sunken" style:font-family="'{family}'" hidden={status !== 'ready'}>
      {#each [16, 24, 36, 56] as size (size)}<p style:font-size="{size}px">{sample}</p>{/each}
    </div>
  {/if}
</section>

<style>
  .panel {
    display: grid;
    gap: .4rem;
    padding: .35rem;
  }

  h2 {
    font-size: .9375rem;
  }

  .sunken {
    padding: .75rem;
    line-height: 1.3;
    overflow-wrap: anywhere;
  }
</style>
