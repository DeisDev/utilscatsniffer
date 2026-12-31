<script lang="ts">
  import { onMount } from 'svelte';
  import type { BuildOptions, PageSource } from '../workers/pdf.worker';
  import { zip } from '../lib/archive';
  import { accept, rename, save, toolFor } from '../lib/files';
  import { receive } from '../lib/handoff.svelte';
  import { formatBytes, t } from '../lib/i18n';
  import { explain } from '../lib/jobs.svelte';
  import { canvasBlob, drawPage, openPdf, pdfPool } from '../lib/pdf';
  import { remember } from '../lib/remember.svelte';
  import { CodedError } from '../lib/rpc';
  import FileDrop from './FileDrop.svelte';
  import Icon from './Icon.svelte';
  import PasswordDialog from './PasswordDialog.svelte';

  interface Page extends PageSource {
    id: number;
    label: string;
    picture: string;
    selected: boolean;
  }

  const id = $props.id();
  let pages = $state<Page[]>([]);
  let options = $state<BuildOptions>({ paper: 'fit', margin: 0, password: '' });
  remember('pdf-arrange', () => options, (saved) => Object.assign(options, saved));
  let progress = $state<number>();
  let error = $state('');
  let saved = $state('');
  let dragged = $state<number>();
  let dialog: PasswordDialog;
  let next = 0;

  const selected = $derived(pages.filter((page) => page.selected));
  const hasPictures = $derived(pages.some((page) => page.page === undefined));

  onMount(() => {
    void add(receive('pdf'));
    return () => pages.forEach(({ picture }) => URL.revokeObjectURL(picture));
  });

  async function add(files: File[]) {
    error = '';
    for (const file of files) {
      try {
        if (toolFor(file) === 'pdf') await addPdf(file);
        else pages.push({ id: next++, file, rotate: 0, label: file.name, picture: URL.createObjectURL(file), selected: false });
      } catch (reason) {
        error = `${file.name}: ${explain(reason)}`;
      }
    }
  }

  async function addPdf(file: File) {
    let password: string | undefined;
    for (;;) {
      try {
        const document = await openPdf(file, password);
        const first = pages.length;
        for (let page = 0; page < document.numPages; page++) {
          pages.push({ id: next++, file, password, page, rotate: 0, label: t('pdf.pageOf', { name: file.name, number: page + 1 }), picture: '', selected: false });
        }
        const added = pages.slice(first);
        for (const page of added) {
          const canvas = await drawPage(document, page.page!, { longest: 260 });
          page.picture = URL.createObjectURL(await canvasBlob(canvas, 'image/webp', 0.8));
        }
        await document.loadingTask.destroy();
        return;
      } catch (reason) {
        if (!(reason instanceof CodedError) || !/password/i.test(reason.code)) throw reason;
        password = await dialog.ask(file.name, reason.code === 'wrongPassword');
        if (password === undefined) return;
      }
    }
  }

  function rotate(by: number) {
    for (const page of selected) page.rotate = (page.rotate + by + 360) % 360;
  }

  function shift(by: 1 | -1) {
    const order = by < 0 ? pages.keys() : [...pages.keys()].reverse();
    for (const index of order) {
      const other = pages[index + by];
      if (pages[index]!.selected && other && !other.selected) [pages[index], pages[index + by]] = [other, pages[index]!];
    }
  }

  function remove() {
    for (const { picture } of selected) URL.revokeObjectURL(picture);
    pages = pages.filter((page) => !page.selected);
  }

  function dropOn(index: number) {
    if (dragged === undefined) return;
    const from = pages.findIndex((page) => page.id === dragged);
    const [page] = pages.splice(from, 1);
    pages.splice(index, 0, page!);
    dragged = undefined;
  }

  const source = ({ file, password, page, rotate }: Page): PageSource => ({ file, password, page, rotate });

  async function build(chosen: Page[], split = false) {
    progress = 0;
    error = '';
    saved = '';
    const settings = $state.snapshot(options);
    const stem = new Set(pages.map((page) => page.file)).size === 1 ? pages[0]!.file.name : `${t('pdf.merged')}.pdf`;
    try {
      let blob: Blob;
      let name: string;
      if (split) {
        const files = [];
        for (const [i, page] of chosen.entries()) {
          const single = await pdfPool.call('build', [[source(page)], settings]);
          files.push({ name: rename(stem, 'pdf', ` ${String(i + 1).padStart(String(chosen.length).length, '0')}`), blob: single });
          progress = (i + 1) / chosen.length;
        }
        blob = await zip(files);
        name = rename(stem, 'zip', ` ${t('pdf.pagesName')}`);
      } else {
        blob = await pdfPool.call('build', [chosen.map(source), settings], { onProgress: (value) => (progress = value) });
        name = rename(stem, 'pdf', stem.startsWith(t('pdf.merged')) ? '' : ` ${t('pdf.pagesName')}`);
      }
      save(blob, name);
      saved = t('archives.created', { name, size: formatBytes(blob.size) });
    } catch (reason) {
      error = explain(reason);
    } finally {
      progress = undefined;
    }
  }
</script>

<PasswordDialog bind:this={dialog} />

<div class="tool-grid">
  <div class="tool-main">
    <div class="toolbar">
      <FileDrop onfiles={add} accept="{accept('pdf', 'images', 'gif')},image/*" label={t('pdf.add')} prompt={t('pdf.drop')} empty={!pages.length} />
      {#if pages.length}
        <button type="button" onclick={() => { const all = selected.length < pages.length; pages.forEach((page) => (page.selected = all)); }}>
          {selected.length < pages.length ? t('pdf.selectAll') : t('pdf.selectNone')}
        </button>
        <button type="button" disabled={!selected.length} onclick={() => rotate(-90)}><Icon name="arrow_rotate_anticlockwise" />{t('pdf.rotateLeft')}</button>
        <button type="button" disabled={!selected.length} onclick={() => rotate(90)}><Icon name="arrow_rotate_clockwise" />{t('pdf.rotateRight')}</button>
        <button type="button" disabled={!selected.length} onclick={() => shift(-1)}><Icon name="arrow_left" />{t('pdf.moveBack')}</button>
        <button type="button" disabled={!selected.length} onclick={() => shift(1)}><Icon name="arrow_right" />{t('pdf.moveForward')}</button>
        <button type="button" disabled={!selected.length} onclick={remove}><Icon name="delete" />{t('pdf.delete')}</button>
      {/if}
    </div>
    {#if error}<div class="note" role="alert"><Icon name="exclamation" /><span>{error}</span></div>{/if}
    {#if pages.length}
      <p class="hint">{t('pdf.arrangeHint')}</p>
      <ol class="sunken pages">
        {#each pages as page, index (page.id)}
          <li
            class={{ selected: page.selected, dragged: dragged === page.id }}
            draggable="true"
            ondragstart={(event) => { dragged = page.id; event.dataTransfer!.effectAllowed = 'move'; event.dataTransfer!.setData('text/plain', page.label); }}
            ondragend={() => (dragged = undefined)}
            ondragover={(event) => dragged !== undefined && event.preventDefault()}
            ondrop={(event) => { if (dragged !== undefined) { event.preventDefault(); dropOn(index); } }}
          >
            <label>
              <span class="sheet">
                {#if page.picture}<img src={page.picture} alt="" style:rotate="{page.rotate}deg" draggable="false" />{/if}
              </span>
              <span class="check">
                <input type="checkbox" bind:checked={page.selected} aria-label={t('pdf.select', { page: page.label })} />
                {index + 1}
              </span>
            </label>
          </li>
        {/each}
      </ol>
    {/if}
  </div>
  <div class="tool-options">
    <fieldset>
      <legend>{t('pdf.output')}</legend>
      <div class="fields">
        {#if hasPictures}
          <div class="field">
            <label for="{id}-paper">{t('pdf.paper')}</label>
            <select id="{id}-paper" bind:value={options.paper}>
              <option value="fit">{t('pdf.paperFit')}</option>
              <option value="a4">{t('pdf.paperA4')}</option>
              <option value="letter">{t('pdf.paperLetter')}</option>
            </select>
          </div>
          <div class="field">
            <label for="{id}-margin">{t('pdf.margin')}</label>
            <div class="with-unit"><input id="{id}-margin" type="number" min="0" max="50" bind:value={options.margin} /><span>{t('pdf.millimeters')}</span></div>
          </div>
        {/if}
        <div class="field">
          <label for="{id}-protect">{t('pdf.protect')}</label>
          <input id="{id}-protect" type="password" autocomplete="new-password" bind:value={options.password} />
        </div>
        {#if progress === undefined}
          <button type="button" class="primary" disabled={!pages.length} onclick={() => build(pages)}><Icon name="disk" />{t('pdf.saveOne')}</button>
          <button type="button" disabled={!selected.length} onclick={() => build(selected)}>{t('pdf.saveSelected')}</button>
          <button type="button" disabled={pages.length < 2} onclick={() => build(selected.length ? selected : pages, true)}>{t('pdf.saveSplit')}</button>
        {:else}
          <progress value={progress} aria-label={t('files.working')}></progress>
        {/if}
      </div>
    </fieldset>
  </div>
</div>
<div class="status-bar">
  <span role="status">{saved || (selected.length ? t('pdf.selected', { count: selected.length }) : t('pdf.count', { count: pages.length }))}</span>
  <span>{t('site.privacy')}</span>
</div>

<style>
  .toolbar :global(.zone) {
    flex: 1;
  }

  .pages {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(8.5rem, 1fr));
    gap: .5rem;
    overflow: auto;
    max-block-size: max(24rem, 100vh - 14rem);
    padding: .5rem;
  }

  li {
    padding: .35rem;
    cursor: grab;
  }

  li.selected {
    background: var(--navy);
    color: white;
  }

  li.dragged {
    opacity: .4;
  }

  li label {
    display: grid;
    justify-items: center;
    gap: .25rem;
    cursor: inherit;
  }

  .sheet {
    display: grid;
    place-items: center;
    inline-size: 100%;
    block-size: 8.5rem;
  }

  @media (min-width: 90rem) {
    .pages {
      grid-template-columns: repeat(auto-fill, minmax(12rem, 1fr));
    }

    .sheet {
      block-size: 12.5rem;
    }
  }

  .sheet img {
    max-inline-size: 90%;
    max-block-size: 100%;
    border: 1px solid black;
    background: white;
  }
</style>
