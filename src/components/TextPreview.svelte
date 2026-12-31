<script lang="ts">
  import { t } from '../lib/i18n';

  let { blob }: { blob?: Blob } = $props();
  const id = $props.id();
  const text = $derived(blob?.slice(0, 50_000).text());
</script>

<section class="panel" aria-labelledby="{id}-title">
  <h2 id="{id}-title">{t('preview.result')}</h2>
  {#if text}{#await text then shown}<pre class="sunken">{shown}</pre>{/await}{:else}<p>{t('preview.waiting')}</p>{/if}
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

  pre {
    overflow: auto;
    max-block-size: calc(var(--view) * .8);
    margin: 0;
    padding: .5rem;
    font: .8125rem/1.4 var(--mono);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
