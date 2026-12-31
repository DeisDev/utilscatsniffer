<script lang="ts">
  import { onMount } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { algorithmName, algorithms, expectedFor, hashFile, parseChecksums, type Algorithm } from '../lib/checksums';
  import { save, toolFor } from '../lib/files';
  import { receive } from '../lib/handoff.svelte';
  import { formatBytes, formatOptions, t } from '../lib/i18n';
  import { explain } from '../lib/jobs.svelte';
  import { remember } from '../lib/remember.svelte';
  import FileDrop from './FileDrop.svelte';
  import Icon from './Icon.svelte';
  import Tabs from './Tabs.svelte';

  interface Item {
    id: number;
    file: File;
    hashes: Record<string, string>;
    /** Algorithms being calculated. */
    pending: string[];
    progress: number;
    error: string;
  }

  const id = $props.id();
  let tab = $state('calculate');
  let items = $state<Item[]>([]);
  let chosen = new SvelteSet<Algorithm>(['md5', 'sha1', 'sha256']);
  let uppercase = $state(false);
  remember('checksums', () => ({ chosen: [...chosen], uppercase }), (saved) => {
    if (saved.chosen) {
      chosen.clear();
      saved.chosen.forEach((name) => chosen.add(name));
    }
    uppercase = saved.uppercase ?? uppercase;
  });
  let expectedText = $state('');
  let copied = $state('');
  let controller = new AbortController();
  let next = 0;

  const expected = $derived(parseChecksums(expectedText));
  const detected = $derived(formatOptions([...new Set(expected.flatMap((entry) => entry.algorithms))].map(algorithmName)));

  onMount(() => {
    const files = receive('checksums');
    if (files.some((file) => toolFor(file) === 'checksums')) tab = 'verify';
    void add(files);
    return () => controller.abort();
  });

  async function add(files: File[]) {
    for (const file of files) {
      const isList = toolFor(file) === 'checksums' || /^(sha|md5|b2|b3)[\w-]*sums?(\.txt)?$/i.test(file.name);
      if (tab === 'verify' && isList && file.size < 5e6) expectedText = await file.text();
      else items.push({ id: next++, file, hashes: {}, pending: [], progress: 0, error: '' });
    }
  }

  const neededFor = (item: Item) =>
    tab === 'calculate' ? [...chosen] : [...new Set(expectedFor(expected, item.file.name).flatMap((entry) => entry.algorithms))];

  // Starts whatever is still missing whenever files, algorithms or the expected list change.
  $effect(() => {
    for (const item of items) {
      const missing = neededFor(item).filter((name) => !(name in item.hashes) && !item.pending.includes(name));
      if (missing.length && !item.error) void hash(item, missing);
    }
  });

  async function hash(item: Item, names: string[]) {
    item.pending.push(...names);
    item.progress = 0;
    const { signal } = controller;
    try {
      const result = await hashFile(item.file, names, { signal, onProgress: (value) => (item.progress = value) });
      Object.assign(item.hashes, result);
    } catch (reason) {
      if (!signal.aborted) item.error = explain(reason);
    } finally {
      item.pending = item.pending.filter((name) => !names.includes(name));
    }
  }

  function clear() {
    controller.abort();
    controller = new AbortController();
    items = [];
  }

  const show = (value: string) => (uppercase ? value.toUpperCase() : value);

  async function copy(key: string, value: string) {
    await navigator.clipboard.writeText(value);
    copied = key;
    setTimeout(() => copied === key && (copied = ''), 2000);
  }

  function saveList(name: Algorithm) {
    const lines = items.filter((item) => item.hashes[name]).map((item) => `${item.hashes[name]}  ${item.file.name}\n`);
    save(new Blob(lines, { type: 'text/plain' }), listName(name));
  }

  const listName = (name: Algorithm) => `${name.toUpperCase()}SUMS`;

  function verdict(item: Item) {
    if (item.error) return { state: 'error', text: item.error } as const;
    if (!expected.length) return { state: 'idle', text: t('checksums.needExpected') } as const;
    const entries = expectedFor(expected, item.file.name);
    if (!entries.length) return { state: 'idle', text: t('checksums.notListed') } as const;
    if (item.pending.length) return { state: 'working', text: '' } as const;
    const match = entries.some((entry) => entry.algorithms.some((name) => item.hashes[name] === entry.value));
    return { state: match ? 'match' : 'mismatch', text: '' } as const;
  }
</script>

<Tabs label={t('tools.checksums.title')} bind:selected={tab} tabs={[{ id: 'calculate', label: t('checksums.tabCalculate') }, { id: 'verify', label: t('checksums.tabVerify') }]}>
  <div class="tool-main">
    {#if tab === 'calculate'}
      <fieldset>
        <legend>{t('checksums.algorithms')}</legend>
        <div class="radios">
          {#each algorithms as { id: name, name: label } (name)}
            <label class="check">
              <input type="checkbox" checked={chosen.has(name)} onchange={(event) => (event.currentTarget.checked ? chosen.add(name) : chosen.delete(name))} />
              {label}
            </label>
          {/each}
        </div>
      </fieldset>
    {:else}
      <p>{t('checksums.verifyIntro')}</p>
      <div class="field">
        <label for="{id}-expected">{t('checksums.expected')}</label>
        <textarea id="{id}-expected" rows="3" spellcheck="false" autocomplete="off" placeholder={t('checksums.expectedPlaceholder')} bind:value={expectedText} aria-describedby="{id}-detected"></textarea>
        <span class="hint" id="{id}-detected" role="status">
          {#if expected.length}
            {t('checksums.detected', { algorithms: detected })}
            {#if expected.length > 1}{t('checksums.listed', { count: expected.length })}.{/if}
          {:else if expectedText.trim()}
            {t('checksums.undetected')}
          {/if}
        </span>
      </div>
    {/if}

    <div class="toolbar">
      <FileDrop onfiles={add} label={t('files.add')} prompt={t('files.dropHere')} empty={!items.length} />
      {#if items.length}
        <button type="button" onclick={clear}><Icon name="cross" />{t('files.clear')}</button>
        {#if tab === 'calculate'}
          <div class="end toolbar">
            <label class="check"><input type="checkbox" bind:checked={uppercase} /> {t('checksums.uppercase')}</label>
            {#each algorithms.filter(({ id: name }) => chosen.has(name)) as { id: name } (name)}
              <button type="button" onclick={() => saveList(name)}><Icon name="disk" />{t('checksums.saveList', { name: listName(name) })}</button>
            {/each}
          </div>
        {/if}
      {/if}
    </div>

    <ul class="results">
      {#each items as item (item.id)}
        {const result = $derived(tab === 'verify' ? verdict(item) : undefined)}
        <li class="panel">
          <h2 class="panel-title">
            <span class="file">{item.file.name}</span>
            <span class="size">{formatBytes(item.file.size)}</span>
            <button type="button" class="icon-button" aria-label={t('files.remove', { name: item.file.name })} onclick={() => (items = items.filter((other) => other.id !== item.id))}><Icon name="cross" /></button>
          </h2>
          <div class="panel-body">
            {#if item.pending.length}<progress value={item.progress} aria-label={t('files.progress', { name: item.file.name })}></progress>{/if}
            {#if result}
              <div role="status">
                {#if result.state === 'match'}
                  <p class="verdict"><img src="/silk/tick.png" width="32" height="32" alt="" /><span><strong>{t('checksums.match')}</strong>{t('checksums.matchText', { name: item.file.name })}</span></p>
                {:else if result.state === 'mismatch'}
                  <p class="verdict"><img src="/silk/exclamation.png" width="32" height="32" alt="" /><span><strong>{t('checksums.mismatch')}</strong>{t('checksums.mismatchText', { name: item.file.name })}</span></p>
                {:else}
                  <p>{result.text}</p>
                {/if}
              </div>
              {#if result.state === 'mismatch'}
                {#each neededFor(item) as name (name)}
                  <p class="hint actual">{t('checksums.actual', { algorithm: algorithmName(name), value: item.hashes[name] ?? '' })}</p>
                {/each}
              {/if}
            {:else if item.error}
              <p>{item.error}</p>
            {:else}
              <dl>
                {#each algorithms.filter(({ id: name }) => chosen.has(name) && item.hashes[name]) as { id: name, name: label } (name)}
                  {const key = $derived(`${item.id}-${name}`)}
                  <dt>{label}</dt>
                  <dd class="sunken"><code>{show(item.hashes[name]!)}</code></dd>
                  <dd>
                    <button type="button" aria-label={t('checksums.copyNamed', { algorithm: label, name: item.file.name })} onclick={() => copy(key, show(item.hashes[name]!))}>
                      {copied === key ? t('checksums.copied') : t('checksums.copy')}
                    </button>
                  </dd>
                {/each}
              </dl>
            {/if}
          </div>
        </li>
      {/each}
    </ul>
    <span class="visually-hidden" role="status">{copied && t('checksums.copied')}</span>
  </div>
</Tabs>
<div class="status-bar"><span>{t('site.privacy')}</span></div>

<style>
  .toolbar :global(.zone) {
    flex: 1;
    min-block-size: 11rem;
  }

  textarea {
    resize: vertical;
    font-family: var(--mono);
  }

  .results {
    display: grid;
    gap: .5rem;
  }

  .file {
    flex: 1;
    overflow-wrap: anywhere;
  }

  .size {
    font-weight: normal;
    font-size: .8125rem;
  }

  h2 .icon-button {
    min-block-size: 1.375rem;
    min-inline-size: 1.5rem;
  }

  dl {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: .3rem .6rem;
  }

  code {
    display: block;
    padding: .2rem .4rem;
    font: .875rem/1.35 var(--mono);
    overflow-wrap: anywhere;
    user-select: all;
  }

  .verdict {
    display: flex;
    align-items: center;
    gap: .75rem;
  }

  .verdict img {
    image-rendering: pixelated;
  }

  .verdict strong {
    display: block;
    font-size: 1.125rem;
  }

  .actual {
    margin-block-start: .4rem;
    overflow-wrap: anywhere;
  }

  @media (max-width: 36rem) {
    dl {
      grid-template-columns: minmax(0, 1fr) auto;
    }

    dt {
      grid-column: 1 / -1;
    }
  }
</style>
