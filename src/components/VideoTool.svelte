<script lang="ts">
  import { t } from '../lib/i18n';
  import Join from './Join.svelte';
  import Record from './Record.svelte';
  import Tabs from './Tabs.svelte';
  import VideoConvert from './VideoConvert.svelte';

  let tab = $state('convert');
</script>

<Tabs
  label={t('tools.video.title')}
  bind:selected={tab}
  tabs={[
    { id: 'convert', label: t('join.tabConvert') },
    { id: 'join', label: t('join.tabJoin') },
    { id: 'record', label: t('record.tab') },
  ]}
>
  {#if tab === 'convert'}<VideoConvert />{:else if tab === 'join'}<Join kind="video" />{:else}<Record kind="video" />{/if}
</Tabs>
