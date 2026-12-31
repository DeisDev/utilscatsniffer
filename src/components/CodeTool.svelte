<script lang="ts">
  import { t } from '../lib/i18n';
  import CodeMake from './CodeMake.svelte';
  import CodeRead from './CodeRead.svelte';
  import Tabs from './Tabs.svelte';

  let tab = $state('make');
</script>

<Tabs
  label={t('tools.codes.title')}
  bind:selected={tab}
  tabs={[
    { id: 'make', label: t('codes.tabMake') },
    { id: 'read', label: t('codes.tabRead') },
  ]}
>
  {#if tab === 'make'}<CodeMake />{:else}<CodeRead />{/if}
</Tabs>
