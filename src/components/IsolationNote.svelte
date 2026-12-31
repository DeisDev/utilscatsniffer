<script lang="ts">
  import { onMount } from 'svelte';
  import { t } from '../lib/i18n';
  import { reloadOnce } from '../lib/isolation';
  import Icon from './Icon.svelte';

  /** Threads need one reload after the first visit. It waits for a click once files are open. */
  let { text, busy }: { text: string; busy: () => boolean } = $props();
  let needed = $state(false);

  onMount(() => {
    if (crossOriginIsolated) return;
    navigator.serviceWorker?.ready.then(() => (needed = busy() || !reloadOnce()));
  });
</script>

{#if needed}
  <div class="note" role="status">
    <Icon name="information" />
    <span>{text}</span>
    <button type="button" onclick={() => location.reload()}>{t('files.reload')}</button>
  </div>
{/if}

<style>
  .note {
    margin-block-end: .75rem;
  }
</style>
