<script lang="ts">
  import { onMount } from 'svelte';
  import { toolFor } from '../lib/files';
  import { receive } from '../lib/handoff.svelte';
  import { t } from '../lib/i18n';
  import ArchiveCreate from './ArchiveCreate.svelte';
  import ArchiveOpen from './ArchiveOpen.svelte';
  import Tabs from './Tabs.svelte';

  let tab = $state('create');
  let received = $state.raw<File[]>([]);
  let ready = $state(false);

  onMount(() => {
    received = receive('archives');
    if (received.length === 1 && toolFor(received[0]!) === 'archives' && !location.hash) tab = 'open';
    ready = true;
  });
</script>

<Tabs label={t('tools.archives.title')} bind:selected={tab} tabs={[{ id: 'create', label: t('archives.tabCreate') }, { id: 'open', label: t('archives.tabExtract') }]}>
  {#key ready}
    {#if tab === 'create'}<ArchiveCreate initial={received} />{:else}<ArchiveOpen initial={received} />{/if}
  {/key}
</Tabs>
