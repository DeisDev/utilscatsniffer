<script lang="ts">
  import { filesFrom } from '../lib/files';
  import { t } from '../lib/i18n';
  import Icon from './Icon.svelte';

  interface Props {
    onfiles: (files: File[]) => void;
    accept?: string;
    multiple?: boolean;
    /** Text of the button and, when nothing is loaded yet, of the big drop area. */
    label: string;
    prompt: string;
    empty: boolean;
  }
  let { onfiles, accept = '', multiple = true, label, prompt, empty }: Props = $props();
  let input: HTMLInputElement;
  let dragging = $state(false);

  const holdsFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files');

  async function drop(event: DragEvent) {
    if (!holdsFiles(event)) return;
    event.preventDefault();
    dragging = false;
    onfiles(await filesFrom(event.dataTransfer!));
  }
</script>

<svelte:window
  ondragover={(event) => { if (holdsFiles(event)) { event.preventDefault(); dragging = true; } }}
  ondragleave={(event) => event.relatedTarget === null && (dragging = false)}
  ondrop={drop}
  onpaste={(event) => event.clipboardData?.files.length && onfiles([...event.clipboardData.files])}
/>
<input bind:this={input} type="file" hidden {accept} {multiple} onchange={() => { onfiles([...input.files!]); input.value = ''; }} />

{#if empty}
  <button type="button" class={['zone', { dragging }]} onclick={() => input.click()}>
    <img src="/silk/folder.png" width="32" height="32" alt="" />
    <strong>{dragging ? t('files.dropRelease') : prompt}</strong>
    <span>{t('files.dropOr')}</span>
  </button>
{:else}
  <button type="button" onclick={() => input.click()}><Icon name="add" />{label}</button>
{/if}

<style>
  .zone,
  .zone:active {
    display: grid;
    place-content: center;
    justify-items: center;
    gap: .5rem;
    inline-size: 100%;
    min-block-size: min(var(--drop), var(--view) - 3rem);
    padding: 1rem;
    background: var(--paper);
    box-shadow: var(--sunken);
  }

  .dragging {
    background: #dceaff;
  }

  strong {
    font-size: 1.25rem;
  }

  img {
    image-rendering: pixelated;
  }
</style>
