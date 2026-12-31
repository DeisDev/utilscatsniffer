<script lang="ts">
  import { onMount } from 'svelte';
  import { compactable, dataDefaults, dataFormats, indentable, type DataFormat, type DataOptions } from '../lib/data-options';
  import { accept, extension, rename, save } from '../lib/files';
  import { receive } from '../lib/handoff.svelte';
  import { formatBytes, t } from '../lib/i18n';
  import { explain } from '../lib/jobs.svelte';
  import { remember } from '../lib/remember.svelte';
  import { convertData } from '../lib/texts';
  import Icon from './Icon.svelte';
  import TextInput from './TextInput.svelte';

  /** Longer text makes text boxes slow, so only its start is shown. */
  const limit = 300_000;
  const id = $props.id();
  let options = $state<DataOptions>({ ...dataDefaults });
  remember('text-convert', () => ({ ...options, from: undefined }), (saved) => Object.assign(options, saved, { from: 'auto' }));
  let text = $state('');
  let file = $state.raw<File>();
  /** What the box showed when the file was opened. Typing replaces the file. */
  let shown = '';
  let result = $state.raw<{ blob: Blob; from: DataFormat; start: string }>();
  let error = $state('');
  let copied = $state(false);

  const name = $derived(file ? rename(file.name, options.to) : `${t('text.fileName')}.${options.to}`);

  onMount(() => {
    const [sent] = receive('text');
    if (sent) void open(sent);
  });

  async function open(chosen: File) {
    shown = await chosen.slice(0, limit).text();
    [file, text] = [chosen, shown];
  }

  $effect(() => {
    const [source, settings] = [text, $state.snapshot(options)];
    copied = false;
    if (file && source !== shown) file = undefined;
    if (!source.trim()) {
      result = undefined;
      error = '';
      return;
    }
    const controller = new AbortController();
    // Waits for a pause in typing.
    const timer = setTimeout(async () => {
      try {
        const { blob, from } = await convertData(file ?? new Blob([source]), extension(file?.name ?? ''), settings, { signal: controller.signal });
        const start = await blob.slice(0, limit).text();
        if (!controller.signal.aborted) [result, error] = [{ blob, from, start }, ''];
      } catch (reason) {
        if (!controller.signal.aborted) [result, error] = [undefined, explain(reason)];
      }
    }, 150);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  });

  async function copy() {
    await navigator.clipboard.writeText(await result!.blob.text());
    copied = true;
  }
</script>

<div class="tool-grid">
  <div class="tool-main">
    <TextInput label={t('text.input')} bind:value={text} accept="{accept('text')},.csv,.tsv" placeholder={t('text.placeholder')} name={file?.name} invalid={!!error} onfile={open} />
    {#if error}<div class="note" role="alert"><Icon name="exclamation" /><span>{error}</span></div>{/if}
    <section class="result" aria-labelledby="{id}-result">
      <div class="toolbar">
        <h2 id="{id}-result">{t('preview.result')}</h2>
        {#if result}<span class="hint">{formatBytes(result.blob.size)}</span>{/if}
        <button type="button" class="end" disabled={!result} onclick={copy}>{t(copied ? 'checksums.copied' : 'checksums.copy')}</button>
        <button type="button" class="primary" disabled={!result} onclick={() => save(result!.blob, name)}><Icon name="disk" />{t('files.save')}</button>
      </div>
      <textarea readonly spellcheck="false" aria-labelledby="{id}-result" placeholder={t('preview.waiting')} value={result?.start ?? ''}></textarea>
      {#if result && result.blob.size > result.start.length * 3}<p class="hint">{t('text.cut')}</p>{/if}
    </section>
  </div>
  <div class="tool-options">
    <fieldset>
      <legend>{t('options.format')}</legend>
      <div class="fields">
        <div class="field">
          <label for="{id}-from">{t('text.from')}</label>
          <select id="{id}-from" bind:value={options.from}>
            <option value="auto">{result && options.from === 'auto' ? t('text.detected', { format: t(`text.formats.${result.from}`) }) : t('text.auto')}</option>
            {#each dataFormats as format (format)}<option value={format}>{t(`text.formats.${format}`)}</option>{/each}
          </select>
        </div>
        <div class="field">
          <label for="{id}-to">{t('text.to')}</label>
          <select id="{id}-to" bind:value={options.to}>
            {#each dataFormats as format (format)}<option value={format}>{t(`text.formats.${format}`)}</option>{/each}
          </select>
        </div>
        {#if indentable.includes(options.to)}
          <div class="field">
            <label for="{id}-indent">{t('text.indent')}</label>
            <select id="{id}-indent" bind:value={options.indent}>
              <option value={2}>{t('text.spaces', { count: 2 })}</option>
              <option value={4}>{t('text.spaces', { count: 4 })}</option>
              {#if compactable.includes(options.to)}
                <option value="tab">{t('text.tab')}</option>
                <option value={0}>{t('text.compact')}</option>
              {/if}
            </select>
          </div>
        {/if}
        <label class="check"><input type="checkbox" bind:checked={options.sort} /> {t('text.sort')}</label>
      </div>
    </fieldset>
  </div>
</div>

<style>
  .tool-main {
    --text-height: calc(var(--view) * .45);
  }

  .result {
    display: grid;
    gap: .3rem;
  }

  h2 {
    font: inherit;
  }

  textarea {
    block-size: calc(var(--view) * .5);
    padding: .5rem;
    font-family: var(--mono);
    line-height: 1.4;
    resize: vertical;
    tab-size: 4;
  }

  @media (min-width: 90rem) {
    .tool-main {
      --text-height: calc(var(--view) - 3rem);
      grid-template-columns: 1fr 1fr;
      align-items: start;
    }

    .note {
      grid-column: 1 / -1;
      grid-row: 1;
    }

    textarea {
      block-size: var(--text-height);
    }
  }
</style>
