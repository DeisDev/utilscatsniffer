<script lang="ts">
  import { onMount } from 'svelte';
  import { openArchive, type OpenArchive } from '../lib/archive';
  import { rename, save, zip } from '../lib/files';
  import { formatBytes, t } from '../lib/i18n';
  import { explain } from '../lib/jobs.svelte';
  import { baseName } from '../lib/checksums';
  import { CodedError } from '../lib/rpc';
  import FileDrop from './FileDrop.svelte';
  import Icon from './Icon.svelte';
  import PasswordDialog from './PasswordDialog.svelte';

  let { initial }: { initial: File[] } = $props();
  let file = $state.raw<File>();
  let archive = $state.raw<OpenArchive>();
  let error = $state('');
  let progress = $state<number>();
  let loading = $state(false);
  let dialog: PasswordDialog;
  const shown = $derived(archive?.entries.slice(0, 1000) ?? []);

  onMount(() => {
    void open(initial);
    return () => archive?.close();
  });

  async function open([chosen]: File[]) {
    if (!chosen) return;
    error = '';
    archive?.close();
    archive = undefined;
    file = chosen;
    loading = true;
    let password = '';
    try {
      for (;;) {
        try {
          archive = await openArchive(chosen, password);
          return;
        } catch (reason) {
          if (!(reason instanceof CodedError) || !/password/i.test(reason.code)) throw reason;
          const answer = await dialog.ask(chosen.name, reason.code === 'wrongPassword');
          if (answer === undefined) return;
          password = answer;
        }
      }
    } catch (reason) {
      error = explain(reason);
    } finally {
      loading = false;
    }
  }

  async function saveEntry(path: string) {
    error = '';
    try {
      save(await archive!.extract(path), baseName(path));
    } catch (reason) {
      error = explain(reason);
    }
  }

  async function saveAll() {
    error = '';
    progress = 0;
    try {
      const files = await archive!.extractAll((value) => (progress = value));
      save(await zip(files.map(({ path, blob }) => ({ name: path, blob }))), rename(file!.name, 'zip'));
    } catch (reason) {
      error = explain(reason);
    } finally {
      progress = undefined;
    }
  }
</script>

<PasswordDialog bind:this={dialog} />

<div class="tool-main">
  <div class="toolbar">
    <FileDrop onfiles={open} multiple={false} label={t('archives.openAnother')} prompt={t('archives.dropOpen')} empty={!archive && !loading} />
    {#if archive}
      <div class="end">
        {#if progress === undefined}
          <button type="button" class="primary" onclick={saveAll}><Icon name="disk" />{t('archives.saveAll')}</button>
        {:else}
          <progress value={progress} aria-label={t('files.working')}></progress>
        {/if}
      </div>
    {/if}
  </div>
  {#if error}<div class="note" role="alert"><Icon name="exclamation" /><span>{error}</span></div>{/if}
  {#if archive && file}
    <div class="list">
      <table>
        <caption class="visually-hidden">{t('archives.contents', { name: file.name })}</caption>
        <thead>
          <tr>
            <th scope="col" class="wide">{t('files.name')}</th>
            <th scope="col">{t('files.size')}</th>
            <th scope="col"><span class="visually-hidden">{t('files.actions')}</span></th>
          </tr>
        </thead>
        <tbody>
          {#each shown as entry, index (index)}
            <tr>
              <th scope="row">{entry.path}</th>
              <td class="number">{formatBytes(entry.size)}</td>
              <td><button type="button" aria-label={t('files.saveNamed', { name: entry.path })} onclick={() => saveEntry(entry.path)}>{t('files.save')}</button></td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</div>
<div class="status-bar">
  <span role="status">{archive ? t('files.summary', { count: archive.entries.length }) : loading ? t('files.working') : t('files.summaryEmpty')}</span>
  <span>{t('site.privacy')}</span>
</div>

<style>
  .toolbar :global(.zone) {
    flex: 1;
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

  tbody button {
    min-block-size: 1.5rem;
  }

  progress {
    inline-size: 10rem;
  }
</style>
