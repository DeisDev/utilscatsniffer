<script lang="ts">
  import { filesFrom } from '../lib/files';
  import { t } from '../lib/i18n';
  import Icon from './Icon.svelte';

  interface Props {
    label: string;
    value: string;
    accept?: string;
    placeholder?: string;
    /** Name of the file the text came from. */
    name?: string;
    invalid?: boolean;
    onfile: (file: File) => void;
  }
  let { label, value = $bindable(), accept = '', placeholder = '', name = '', invalid = false, onfile }: Props = $props();
  const id = $props.id();
  let input: HTMLInputElement;
  let dragging = $state(false);

  async function drop(event: DragEvent) {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    dragging = false;
    const [file] = await filesFrom(event.dataTransfer);
    if (file) onfile(file);
  }

  function over(event: DragEvent) {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    dragging = true;
  }
</script>

<input bind:this={input} type="file" hidden {accept} onchange={() => { if (input.files?.[0]) onfile(input.files[0]); input.value = ''; }} />

<div class="box">
  <div class="toolbar">
    <label for="{id}-text">{label}</label>
    {#if name}<span class="hint">{name}</span>{/if}
    <button type="button" class="end" onclick={() => input.click()}><Icon name="folder" />{t('text.open')}</button>
    <button type="button" disabled={!value} onclick={() => (value = '')}>{t('text.clear')}</button>
  </div>
  <textarea
    id="{id}-text"
    class={{ dragging }}
    bind:value
    {placeholder}
    spellcheck="false"
    autocomplete="off"
    autocapitalize="off"
    aria-invalid={invalid}
    ondragover={over}
    ondragleave={() => (dragging = false)}
    ondrop={drop}
  ></textarea>
</div>

<style>
  .box {
    display: grid;
    gap: .3rem;
    min-inline-size: 0;
  }

  .hint {
    overflow: hidden;
    max-inline-size: 14rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  textarea {
    block-size: var(--text-height, 14rem);
    padding: .5rem;
    font-family: var(--mono);
    line-height: 1.4;
    resize: vertical;
    tab-size: 4;
  }

  .dragging {
    background: #dceaff;
  }
</style>
