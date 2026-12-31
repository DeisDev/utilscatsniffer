<script lang="ts">
  import { onMount } from 'svelte';
  import { accept, rename, save } from '../lib/files';
  import { formatBytes, formatChange, t } from '../lib/i18n';
  import { explain } from '../lib/jobs.svelte';
  import { pdfPool } from '../lib/pdf';
  import { remember } from '../lib/remember.svelte';
  import { CodedError } from '../lib/rpc';
  import type { CompressOptions } from '../workers/pdf.worker';
  import FileDrop from './FileDrop.svelte';
  import Goal from './Goal.svelte';
  import Icon from './Icon.svelte';
  import PasswordDialog from './PasswordDialog.svelte';
  import Slider from './Slider.svelte';

  interface Item {
    id: number;
    file: File;
    progress?: number;
    blob?: Blob;
    note?: string;
    failed?: boolean;
  }
  const id = $props.id();
  let items = $state<Item[]>([]);
  let options = $state<CompressOptions>({ mode: 'quality', quality: 70, target: 5, dpi: 150 });
  remember('pdf-compress', () => options, (saved) => Object.assign(options, saved));
  let dialog: PasswordDialog;
  let controller = new AbortController();
  let next = 0;
  const busy = $derived(items.some((item) => item.progress !== undefined));

  onMount(() => () => controller.abort());

  async function compress() {
    controller = new AbortController();
    await Promise.all(items.map(run));
  }

  async function run(item: Item) {
    let password: string | undefined;
    item.progress = 0;
    item.blob = item.note = undefined;
    item.failed = false;
    const settings = $state.snapshot(options);
    for (;;) {
      try {
        const result = await pdfPool.call('compress', [item.file, password, settings], {
          signal: controller.signal,
          onProgress: (value) => (item.progress = value),
        });
        item.blob = result.blob;
        item.note = !result.fits ? t('options.missed') : result.unchanged ? t('pdf.unchanged') : undefined;
        break;
      } catch (reason) {
        if (controller.signal.aborted) break;
        if (reason instanceof CodedError && /password/i.test(reason.code)) {
          password = await dialog.ask(item.file.name, reason.code === 'wrongPassword');
          if (password !== undefined) continue;
        }
        item.note = explain(reason);
        item.failed = true;
        break;
      }
    }
    item.progress = undefined;
  }
</script>

<PasswordDialog bind:this={dialog} />

<div class="tool-grid">
  <div class="tool-main">
    <div class="toolbar">
      <FileDrop
        onfiles={(files) => items.push(...files.map((file) => ({ id: next++, file })))}
        accept={accept('pdf')}
        label={t('files.add')}
        prompt={t('files.dropHere')}
        empty={!items.length}
      />
      {#if items.length}
        <button type="button" onclick={() => { controller.abort(); items = []; }}><Icon name="cross" />{t('files.clear')}</button>
        <div class="end">
          {#if busy}
            <button type="button" onclick={() => controller.abort()}>{t('files.stop')}</button>
          {:else}
            <button type="button" class="primary" onclick={compress}>{t('pdf.tabCompress')}</button>
          {/if}
        </div>
      {/if}
    </div>
    {#if items.length}
      <div class="list">
        <table>
          <caption class="visually-hidden">{t('files.list')}</caption>
          <thead>
            <tr>
              <th scope="col" class="wide">{t('files.name')}</th>
              <th scope="col">{t('files.size')}</th>
              <th scope="col">{t('files.result')}</th>
              <th scope="col"><span class="visually-hidden">{t('files.actions')}</span></th>
            </tr>
          </thead>
          <tbody>
            {#each items as item (item.id)}
              <tr>
                <th scope="row">{item.file.name}{#if item.note}<span class="hint with-unit"><Icon name={item.failed ? 'exclamation' : 'information'} />{item.note}</span>{/if}</th>
                <td class="number">{formatBytes(item.file.size)}</td>
                <td class="number result">
                  {#if item.progress !== undefined}
                    <progress value={item.progress} aria-label={t('files.progress', { name: item.file.name })}></progress>
                  {:else if item.blob}
                    {formatBytes(item.blob.size)} ({formatChange(item.file.size, item.blob.size)})
                  {/if}
                </td>
                <td class="number">
                  <button type="button" disabled={!item.blob} onclick={() => save(item.blob!, rename(item.file.name, 'pdf', ` ${t('pdf.compressed')}`))} aria-label={t('files.saveNamed', { name: item.file.name })}>{t('files.save')}</button>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </div>
  <div class="tool-options">
    <fieldset>
      <legend>{t('options.compression')}</legend>
      <div class="fields">
        <Goal bind:mode={options.mode} bind:target={options.target}>
          <Slider label={t('options.quality')} bind:value={options.quality} min={1} max={100} />
        </Goal>
        <div class="field">
          <label for="{id}-dpi">{t('pdf.dpi')}</label>
          <select id="{id}-dpi" bind:value={options.dpi}>
            {#each [300, 200, 150, 100, 72] as dpi (dpi)}<option value={dpi}>{t('pdf.dpiValue', { count: dpi })}</option>{/each}
          </select>
        </div>
      </div>
    </fieldset>
  </div>
</div>

<style>
  .toolbar :global(.zone) {
    flex: 1;
  }

  .wide {
    inline-size: 100%;
  }

  .result {
    min-inline-size: 9rem;
  }

  tbody th {
    overflow-wrap: anywhere;
  }
</style>
