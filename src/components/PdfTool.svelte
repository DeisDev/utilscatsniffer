<script lang="ts">
  import { t } from '../lib/i18n';
  import PdfArrange from './PdfArrange.svelte';
  import PdfCompress from './PdfCompress.svelte';
  import PdfPictures from './PdfPictures.svelte';
  import Tabs from './Tabs.svelte';

  let tab = $state('arrange');
</script>

<Tabs
  label={t('tools.pdf.title')}
  bind:selected={tab}
  tabs={[
    { id: 'arrange', label: t('pdf.tabArrange') },
    { id: 'compress', label: t('pdf.tabCompress') },
    { id: 'pictures', label: t('pdf.tabPictures') },
  ]}
>
  {#if tab === 'arrange'}<PdfArrange />{:else if tab === 'compress'}<PdfCompress />{:else}<PdfPictures />{/if}
</Tabs>
