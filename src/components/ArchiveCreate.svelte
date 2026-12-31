<script lang="ts">
  import { onMount } from 'svelte';
  import { createArchive } from '../lib/archive';
  import { pathOf, save, unique } from '../lib/files';
  import { formatBytes, t } from '../lib/i18n';
  import { explain } from '../lib/jobs.svelte';
  import { remember } from '../lib/remember.svelte';
  import type { ArchiveOptions } from '../workers/archive.worker';
  import FileDrop from './FileDrop.svelte';
  import Icon from './Icon.svelte';

  let { initial }: { initial: File[] } = $props();
  const id = $props.id();
  let files = $state.raw<{ path: string; file: File }[]>([]);
  let options = $state<ArchiveOptions>({ format: 'zip', level: 6, password: '' });
  remember('archive', () => options, (saved) => Object.assign(options, saved));
  let name = $state('');
  let progress = $state<number>();
  let error = $state('');
  let saved = $state('');
  let folder: HTMLInputElement;
  let controller: AbortController | undefined;

  const total = $derived(files.reduce((sum, { file }) => sum + file.size, 0));
  const shown = $derived(files.slice(0, 500));
  const lockable = $derived(options.format === 'zip' || options.format === '7z');
  const suggested = $derived(
    files.length === 1 ? files[0]!.file.name.replace(/\.[^.]+$/, '') : files[0]?.path.includes('/') ? files[0].path.split('/')[0]! : t('archives.defaultName'),
  );

  onMount(() => {
    add(initial);
    return () => controller?.abort();
  });

  function add(added: File[]) {
    const used = new Set(files.map(({ path }) => path.toLowerCase()));
    files = [...files, ...added.map((file) => ({ path: unique(pathOf(file), used), file }))];
  }

  async function create() {
    controller = new AbortController();
    progress = 0;
    error = saved = '';
    try {
      const settings = $state.snapshot(options);
      if (!lockable) settings.password = '';
      const blob = await createArchive(files, settings, { signal: controller.signal, onProgress: (value) => (progress = value) });
      const fileName = `${name.trim() || suggested}.${options.format}`;
      save(blob, fileName);
      saved = t('archives.created', { name: fileName, size: formatBytes(blob.size) });
    } catch (reason) {
      if (!controller.signal.aborted) error = explain(reason);
    } finally {
      progress = undefined;
    }
  }
</script>

<div class="tool-grid">
  <div class="tool-main">
    <div class="toolbar">
      <FileDrop onfiles={add} label={t('files.add')} prompt={t('archives.dropCreate')} empty={!files.length} />
      <button type="button" onclick={() => folder.click()}><Icon name="folder" />{t('archives.addFolder')}</button>
      <input bind:this={folder} type="file" webkitdirectory hidden onchange={() => { add([...folder.files!]); folder.value = ''; }} />
      {#if files.length}<button type="button" onclick={() => (files = [])}><Icon name="cross" />{t('files.clear')}</button>{/if}
    </div>
    {#if error}<div class="note" role="alert"><Icon name="exclamation" /><span>{error}</span></div>{/if}
    {#if files.length}
      <div class="list">
        <table>
          <caption class="visually-hidden">{t('files.list')}</caption>
          <thead><tr><th scope="col" class="wide">{t('files.name')}</th><th scope="col">{t('files.size')}</th><th scope="col"><span class="visually-hidden">{t('files.actions')}</span></th></tr></thead>
          <tbody>
            {#each shown as entry (entry.path)}
              <tr>
                <th scope="row">{entry.path}</th>
                <td class="number">{formatBytes(entry.file.size)}</td>
                <td><button type="button" class="icon-button" aria-label={t('files.remove', { name: entry.path })} onclick={() => (files = files.filter((other) => other !== entry))}><Icon name="cross" /></button></td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </div>
  <div class="tool-options">
    <fieldset>
      <legend>{t('options.title')}</legend>
      <div class="fields">
        <div class="field">
          <label for="{id}-format">{t('options.format')}</label>
          <select id="{id}-format" bind:value={options.format} onchange={() => { if (options.format !== 'zip') options.level ||= 6; }}>
            <option value="zip">{t('archives.formats.zip')}</option>
            <option value="7z">{t('archives.formats.sevenZip')}</option>
            <option value="tar.gz">{t('archives.formats.tarGz')}</option>
            <option value="tar.xz">{t('archives.formats.tarXz')}</option>
            <option value="tar">{t('archives.formats.tar')}</option>
          </select>
        </div>
        {#if options.format !== 'tar'}
          <div class="field">
            <label for="{id}-level">{t('archives.level')}</label>
            <select id="{id}-level" bind:value={options.level}>
              {#if options.format === 'zip'}<option value={0}>{t('archives.levelNone')}</option>{/if}
              <option value={1}>{t('archives.levelFast')}</option>
              <option value={6}>{t('archives.levelNormal')}</option>
              <option value={9}>{t('archives.levelBest')}</option>
            </select>
          </div>
        {/if}
        {#if lockable}
          <div class="field">
            <label for="{id}-password">{t('archives.password')}</label>
            <input id="{id}-password" type="password" autocomplete="new-password" bind:value={options.password} aria-describedby="{id}-password-hint" />
            {#if options.password}<span class="hint" id="{id}-password-hint">{t('archives.passwordHint')}</span>{/if}
          </div>
        {/if}
        <div class="field">
          <label for="{id}-name">{t('archives.name')}</label>
          <input id="{id}-name" type="text" autocomplete="off" placeholder={suggested} bind:value={name} />
        </div>
        {#if progress === undefined}
          <button type="button" class="primary" disabled={!files.length} onclick={create}><Icon name="page_white_zip" />{t('archives.create')}</button>
        {:else}
          <progress value={progress} aria-label={t('files.working')}></progress>
          <button type="button" onclick={() => controller?.abort()}>{t('files.stop')}</button>
        {/if}
      </div>
    </fieldset>
  </div>
</div>
<div class="status-bar">
  <span role="status">{saved || (files.length ? `${t('files.summary', { count: files.length })}, ${formatBytes(total)}` : t('files.summaryEmpty'))}</span>
  <span>{t('site.privacy')}</span>
</div>

<style>
  .toolbar :global(.zone) {
    flex: 1 1 100%;
  }

  .list {
    max-block-size: var(--view);
  }

  .wide {
    inline-size: 100%;
  }

  tbody th {
    overflow-wrap: anywhere;
  }

  tbody .icon-button {
    min-block-size: 1.5rem;
    min-inline-size: 1.5rem;
  }
</style>
