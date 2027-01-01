<script lang="ts" generics="R extends { blob: Blob }, O extends object, E">
  import { onMount, type Snippet } from 'svelte';
  import { zip } from '../lib/archive';
  import { accept, belongs, filesFrom, save, toolFor, type Tool } from '../lib/files';
  import { receive, sendTo } from '../lib/handoff.svelte';
  import { formatBytes, formatChange, t } from '../lib/i18n';
  import type { Job, JobList } from '../lib/jobs.svelte';
  import { crashed } from '../lib/memory';
  import Icon from './Icon.svelte';

  interface Props {
    tool: Tool;
    list: JobList<R, O, E>;
    /** Tools whose files belong here. */
    accepts: Tool[];
    nameFor: (job: Job<R, E>) => string;
    auto?: boolean;
    /** Extra text under a file name. */
    detail?: (job: Job<R, E>) => string | undefined;
    /** Shown when a result misses its size or has another problem. */
    warning?: (job: Job<R, E>) => string | undefined;
    preview: Snippet<[Job<R, E>]>;
    options: Snippet;
    /** Off when a different size says nothing, because the format is another one. */
    comparable?: boolean;
    /** Takes files of another tool when this page has a place for them, and says whether it did. */
    elsewhere?: (tool: Tool, files: File[]) => boolean;
    /** Another way to add files. */
    extra?: Snippet;
  }
  let { tool, list, accepts, nameFor, auto = $bindable(), detail, warning, preview, options, comparable = true, elsewhere, extra }: Props = $props();

  let input: HTMLInputElement;
  let dragging = $state(false);
  let zipping = $state(false);
  let misplaced = $state<{ tool: Tool; files: File[] }>();
  let ready = $state(false);
  let recovered = $state(false);

  const totals = $derived.by(() => {
    const done = list.jobs.filter((job) => job.result);
    return {
      before: done.reduce((sum, job) => sum + job.file.size, 0),
      after: done.reduce((sum, job) => sum + job.result!.blob.size, 0),
    };
  });
  const pending = $derived(list.jobs.some((job) => job.key !== list.keyFor(job)));

  onMount(() => {
    list.restore();
    add(receive(tool));
    ready = true;
    recovered = crashed;
  });

  function add(files: File[]) {
    const fitting: File[] = [];
    const others = new Map<Tool, File[]>();
    for (const file of files) {
      const home = toolFor(file);
      // Unknown names still get a chance, since names are often wrong.
      if (!home || accepts.includes(home) || belongs(file, accepts)) fitting.push(file);
      else others.set(home, [...(others.get(home) ?? []), file]);
    }
    const [other] = others;
    misplaced = other && !elsewhere?.(other[0], other[1]) ? { tool: other[0], files: other[1] } : undefined;
    if (fitting.length) list.add(fitting);
  }

  async function drop(event: DragEvent) {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    dragging = false;
    add(await filesFrom(event.dataTransfer));
  }

  function over(event: DragEvent) {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    dragging = true;
  }

  async function paste(event: ClipboardEvent) {
    if (!event.clipboardData?.files.length) return;
    event.preventDefault();
    add([...event.clipboardData.files]);
  }

  async function saveAll() {
    zipping = true;
    try {
      const files = list.jobs.filter((job) => job.result).map((job) => ({ name: nameFor(job), blob: job.result!.blob }));
      if (files.length === 1) save(files[0]!.blob, files[0]!.name);
      else save(await zip(files), `${tool}.zip`);
    } finally {
      zipping = false;
    }
  }

  function status(job: Job<R, E>): string {
    if (job.loading) return t('files.loading');
    if (list.outdated(job)) return t('files.outdated');
    switch (job.status) {
      case 'queued':
        return t('files.queued');
      case 'working':
        return t('files.working');
      case 'error':
        return t('files.failed');
      case 'done':
        return comparable ? formatChange(job.file.size, job.result!.blob.size) : t('files.done');
      default:
        return t('files.waiting');
    }
  }

  // Writing settings down and converting wait for a pause, so dragging a slider stays smooth.
  $effect(() => {
    JSON.stringify(list.options);
    if (!ready) return;
    const timer = setTimeout(() => list.remember(), 300);
    return () => clearTimeout(timer);
  });

  $effect(() => {
    if (!ready || !auto || !pending) return;
    JSON.stringify(list.options);
    const timer = setTimeout(() => list.convert(), 180);
    return () => clearTimeout(timer);
  });

  function leaving(event: BeforeUnloadEvent) {
    if (list.busy) event.preventDefault();
  }
</script>

<svelte:window
  ondragover={over}
  ondragleave={(event) => event.relatedTarget === null && (dragging = false)}
  ondrop={drop}
  onpaste={paste}
  onbeforeunload={leaving}
/>

<input
  bind:this={input}
  type="file"
  multiple
  hidden
  accept={accept(...accepts) + (accepts.includes('images') ? ',image/*' : accepts.includes('audio') ? ',audio/*' : accepts.includes('video') ? ',video/*' : '')}
  onchange={() => { add([...input.files!]); input.value = ''; }}
/>

<div class="tool-grid">
  <div class={['tool-main', { filled: list.jobs.length }]}>
    {#if recovered}
      <div class="note" role="status">
        <Icon name="exclamation" />
        <span>{t('files.crashed')}</span>
        <button type="button" onclick={() => (recovered = false)}>{t('files.dismiss')}</button>
      </div>
    {/if}
    {#if misplaced}
      <div class="note" role="status">
        <Icon name="information" />
        <span>{t('files.wrongTool', { name: misplaced.files[0]!.name, tool: t(`tools.${misplaced.tool}.name`) })}</span>
        <button type="button" onclick={() => sendTo(misplaced!.tool, misplaced!.files)}>{t('files.wrongToolOpen')}</button>
        <button type="button" onclick={() => (misplaced = undefined)}>{t('files.dismiss')}</button>
      </div>
    {/if}

    {#if list.jobs.length === 0}
      <button type="button" class={['drop-zone sunken', { dragging }]} onclick={() => input.click()}>
        <img src="/silk/folder.png" width="32" height="32" alt="" />
        <strong>{dragging ? t('files.dropRelease') : t('files.dropHere')}</strong>
        <span>{t('files.dropOr')}</span>
      </button>
      {@render extra?.()}
    {:else}
      <div class="toolbar">
        <button type="button" onclick={() => input.click()}><Icon name="add" />{t('files.add')}</button>
        <button type="button" onclick={() => list.clear()}><Icon name="cross" />{t('files.clear')}</button>
        <div class="end toolbar">
          {#if auto !== undefined}
            <label class="check"><input type="checkbox" bind:checked={auto} /> {t('files.auto')}</label>
          {/if}
          {#if list.busy}
            <button type="button" onclick={() => { if (auto) auto = false; list.stop(); }}>{t('files.stop')}</button>
          {:else if !auto}
            <button type="button" class="primary" disabled={!pending} onclick={() => list.convert()}>{t('files.convert', { count: list.jobs.length })}</button>
          {/if}
          <button type="button" class={{ primary: !pending }} disabled={!totals.after || zipping} onclick={saveAll}>
            <Icon name="disk" />{zipping ? t('files.saving') : list.jobs.length === 1 ? t('files.save') : t('files.saveAll')}
          </button>
        </div>
      </div>

      {@render extra?.()}
      <div class={['list files', { dragging }]}>
        <table>
          <caption class="visually-hidden">{t('files.list')}</caption>
          <thead>
            <tr>
              <th scope="col" class="name">{t('files.name')}</th>
              <th scope="col">{t('files.size')}</th>
              <th scope="col">{t('files.result')}</th>
              <th scope="col">{t('files.status')}</th>
              <th scope="col"><span class="visually-hidden">{t('files.actions')}</span></th>
            </tr>
          </thead>
          <tbody>
            {#each list.jobs as job (job.id)}
              {const problem = $derived(job.status === 'error' ? job.error : job.result && warning?.(job))}
              <tr class={{ selected: job.id === list.selectedId }} onclick={() => (list.selectedId = job.id)}>
                <th scope="row" class="name">
                  <button type="button" class="select" aria-pressed={job.id === list.selectedId} onclick={() => (list.selectedId = job.id)}>
                    {job.file.name}
                  </button>
                  {#if !problem && detail?.(job)}
                    <span class="detail">{detail(job)}</span>
                  {/if}
                </th>
                <td class="number">{formatBytes(job.file.size)}</td>
                <td class="number">{job.result && job.status !== 'error' ? formatBytes(job.result.blob.size) : ''}</td>
                <td class="number status">
                  {#if job.status === 'working' && !job.loading}
                    <progress value={job.progress} aria-label={t('files.progress', { name: job.file.name })}></progress>
                  {:else}
                    {status(job)}
                  {/if}
                </td>
                <td class="actions">
                  <button
                    type="button"
                    disabled={!job.result || job.status !== 'done'}
                    aria-label={t('files.saveNamed', { name: nameFor(job) })}
                    onclick={(event) => { event.stopPropagation(); save(job.result!.blob, nameFor(job)); }}>{t('files.save')}</button
                  >
                  <button
                    type="button"
                    class="icon-button"
                    aria-label={t('files.remove', { name: job.file.name })}
                    onclick={(event) => { event.stopPropagation(); list.remove(job); }}><Icon name="cross" /></button
                  >
                </td>
              </tr>
              {#if problem}
                <tr class={['problem', { selected: job.id === list.selectedId }]} onclick={() => (list.selectedId = job.id)}>
                  <td colspan="5"><span><Icon name={job.status === 'error' ? 'exclamation' : 'error'} />{problem}</span></td>
                </tr>
              {/if}
            {/each}
          </tbody>
        </table>
      </div>

      {#if list.selected}
        {#key list.selected.id}
          {@render preview(list.selected)}
        {/key}
      {/if}
    {/if}
  </div>

  <div class="tool-options">
    {@render options()}
    <button type="button" class="reset" onclick={() => list.reset()}>{t('options.reset')}</button>
  </div>
</div>

<div class="status-bar">
  <span role="status">
    {#if !list.jobs.length}
      {t('files.summaryEmpty')}
    {:else if list.done}
      {t('files.summaryDone', { done: list.done, count: list.jobs.length })}
    {:else}
      {t('files.summary', { count: list.jobs.length })}
    {/if}
  </span>
  {#if totals.after && comparable}
    <span>{t('files.summarySaved', { before: formatBytes(totals.before), after: formatBytes(totals.after), change: formatChange(totals.before, totals.after) })}</span>
  {/if}
  <span>{t('site.privacy')}</span>
</div>

<style>
  .drop-zone {
    display: grid;
    place-content: center;
    justify-items: center;
    gap: .5rem;
    inline-size: 100%;
    min-block-size: var(--drop);
    padding: 1rem;
    background: var(--paper);
    box-shadow: var(--sunken);
    white-space: normal;
  }

  .drop-zone:active {
    box-shadow: var(--sunken);
    padding: 1rem;
  }

  .drop-zone strong {
    font-size: 1.25rem;
  }

  .drop-zone img {
    image-rendering: pixelated;
  }

  .dragging {
    background: #dceaff;
  }

  .files {
    max-block-size: 17rem;
  }

  /* Files and preview side by side when both fit. */
  @media (min-width: 90rem) {
    .filled {
      grid-template-columns: minmax(30rem, 2fr) minmax(0, 3fr);
      align-items: start;
    }

    .filled > .toolbar,
    .filled > .note,
    .filled > :global(.google) {
      grid-column: 1 / -1;
    }

    .files {
      max-block-size: var(--view);
    }
  }

  .name {
    inline-size: 100%;
    max-inline-size: 0;
  }

  .select {
    display: block;
    overflow: hidden;
    inline-size: 100%;
    min-block-size: 1.5rem;
    padding: 0;
    background: none;
    box-shadow: none;
    color: inherit;
    text-align: start;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .select:active,
  .select[aria-pressed='true'] {
    padding: 0;
    background: none;
    box-shadow: none;
  }

  .select:focus-visible {
    outline: 1px dotted currentColor;
    outline-offset: -1px;
  }

  tr {
    cursor: pointer;
  }

  tr.selected {
    background: var(--navy);
    color: white;
  }

  .problem td {
    padding-block-start: 0;
    white-space: normal;
  }

  .problem span,
  .detail {
    display: flex;
    gap: .3rem;
    padding-block-end: .2rem;
    font-size: .8125rem;
  }

  .status {
    min-inline-size: 7.5rem;
  }

  .actions {
    white-space: nowrap;
  }

  .actions button {
    min-block-size: 1.5rem;
    vertical-align: middle;
  }

  .actions .icon-button {
    min-inline-size: 1.5rem;
  }

  .reset {
    justify-self: end;
  }

  @media (pointer: coarse) {
    .actions button {
      min-block-size: 2.25rem;
      min-inline-size: 2.25rem;
    }
  }

  /* Names get a line of their own, because the other columns leave no room for them. */
  @media (max-width: 36rem) {
    thead,
    td.number:nth-child(2) {
      display: none;
    }

    table,
    tbody {
      display: block;
    }

    tr {
      display: grid;
      grid-template-columns: auto 1fr auto;
      align-items: center;
    }

    .name {
      grid-column: 1 / -1;
      max-inline-size: none;
      padding-block-end: 0;
    }

    .problem td {
      grid-column: 1 / -1;
    }

    .number:empty {
      padding: 0;
    }

    .status {
      min-inline-size: 5rem;
      text-align: start;
    }
  }
</style>
