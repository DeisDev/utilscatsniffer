<script lang="ts">
  import { filesFrom, toolFor } from '../lib/files';
  import { sendTo } from '../lib/handoff.svelte';
  import { t } from '../lib/i18n';
  import Icon from './Icon.svelte';

  let input: HTMLInputElement;
  let dragging = $state(false);
  let unknown = $state.raw<File[]>([]);

  function route(files: File[]) {
    if (!files.length) return;
    const tool = toolFor(files[0]!);
    if (tool) sendTo(tool, files);
    else unknown = files;
  }

  async function drop(event: DragEvent) {
    event.preventDefault();
    dragging = false;
    if (event.dataTransfer) route(await filesFrom(event.dataTransfer));
  }
</script>

<svelte:window
  ondragover={(event) => { event.preventDefault(); dragging = true; }}
  ondragleave={(event) => event.relatedTarget === null && (dragging = false)}
  ondrop={drop}
  onpaste={(event) => route([...(event.clipboardData?.files ?? [])])}
/>
<input bind:this={input} type="file" multiple hidden onchange={() => { route([...input.files!]); input.value = ''; }} />

<div class={['drop', { dragging }]}>
  <img src="/silk/folder.png" width="48" height="48" alt="" />
  <strong>{dragging ? t('files.dropRelease') : t('home.drop')}</strong>
  <span>{t('home.dropHint')}</span>
  <button type="button" class="primary" onclick={() => input.click()}>{t('home.browse')}</button>
</div>
{#if unknown.length}
  <div class="note" role="status">
    <Icon name="information" />
    <span>{t('home.unknown', { name: unknown[0]!.name })}</span>
    <button type="button" onclick={() => sendTo('archives', unknown)}>{t('home.openArchives')}</button>
    <button type="button" onclick={() => sendTo('checksums', unknown)}>{t('home.openChecksums')}</button>
  </div>
{/if}

<style>
  .drop {
    display: grid;
    justify-items: center;
    align-content: center;
    gap: .4rem;
    min-block-size: clamp(14rem, 100vh - 38rem, 36rem);
    padding: 1.25rem;
    background: var(--silver);
    box-shadow: var(--raised);
    text-align: center;
  }

  .dragging {
    background: var(--dots);
    box-shadow: var(--pressed);
  }

  img {
    image-rendering: pixelated;
  }

  strong {
    font-size: 1.25rem;
  }

  button {
    margin-block-start: .5rem;
  }

  .note {
    margin-block-start: .5rem;
  }
</style>
