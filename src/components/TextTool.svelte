<script lang="ts">
  import { t } from '../lib/i18n';
  import DataConvert from './DataConvert.svelte';
  import Tabs from './Tabs.svelte';
  import TextCompare from './TextCompare.svelte';

  let tab = $state('convert');
</script>

<Tabs
  label={t('tools.text.title')}
  bind:selected={tab}
  tabs={[
    { id: 'convert', label: t('text.tabConvert') },
    { id: 'compare', label: t('text.tabCompare') },
  ]}
>
  {#if tab === 'convert'}<DataConvert />{:else}<TextCompare />{/if}
</Tabs>
