<script lang="ts">
  import { onMount } from 'svelte';
  import type { AudioFormat } from '../lib/audio-options';
  import { accept, save } from '../lib/files';
  import { formatBytes, formatTime, t } from '../lib/i18n';
  import { explain } from '../lib/jobs.svelte';
  import { joinAudio, joinVideo, type Joined } from '../lib/join';
  import { remember } from '../lib/remember.svelte';
  import FileDrop from './FileDrop.svelte';
  import Icon from './Icon.svelte';
  import Slider from './Slider.svelte';

  let { kind }: { kind: 'audio' | 'video' } = $props();
  const id = $props.id();
  let files = $state<{ id: number; file: File }[]>([]);
  let options = $state({ audio: 'mp3' as AudioFormat, video: 'mp4' as 'mp4' | 'mkv' | 'mov', quality: 80, gap: 0 });
  // svelte-ignore state_referenced_locally
  remember(`join-${kind}`, () => options, (saved) => Object.assign(options, saved));
  let progress = $state<number>();
  let error = $state('');
  let result = $state.raw<Joined>();
  let url = $state('');
  let controller: AbortController | undefined;
  let next = 0;

  onMount(() => () => controller?.abort());

  // A new order or format makes the finished file outdated.
  $effect(() => {
    JSON.stringify([files.map((entry) => entry.id), options]);
    result = undefined;
  });

  $effect(() => {
    if (!result) return;
    const address = URL.createObjectURL(result.blob);
    url = address;
    return () => URL.revokeObjectURL(address);
  });

  function add(added: File[]) {
    // Numbered files usually belong in number order.
    const sorted = added.toSorted((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    files.push(...sorted.map((file) => ({ id: next++, file })));
  }

  function move(index: number, by: number) {
    const [entry] = files.splice(index, 1);
    files.splice(index + by, 0, entry!);
  }

  async function join() {
    controller = new AbortController();
    const { signal } = controller;
    progress = 0;
    error = '';
    const call = { signal, onProgress: (value: number) => (progress = value) };
    const chosen = files.map(({ file }) => file);
    try {
      result = kind === 'audio' ? await joinAudio(chosen, options.audio, options.gap, call) : await joinVideo(chosen, options.video, options.quality, call);
    } catch (reason) {
      if (!signal.aborted) error = explain(reason);
    } finally {
      progress = undefined;
    }
  }

  let duration = $state(0);
</script>

<div class="tool-grid">
  <div class="tool-main">
    <div class="toolbar">
      <FileDrop onfiles={add} accept={`${accept(kind)},${kind}/*`} label={t('files.add')} prompt={t('files.dropHere')} empty={!files.length} />
      {#if files.length}
        <button type="button" onclick={() => { controller?.abort(); files = []; }}><Icon name="cross" />{t('files.clear')}</button>
        <div class="end toolbar">
          {#if progress !== undefined}
            <progress value={progress} aria-label={t('files.working')}></progress>
            <button type="button" onclick={() => controller?.abort()}>{t('files.stop')}</button>
          {:else}
            <button type="button" class={{ primary: !result }} disabled={files.length < 2} onclick={join}>{t('join.join')}</button>
          {/if}
        </div>
      {/if}
    </div>
    {#if error}<div class="note" role="alert"><Icon name="exclamation" /><span>{error}</span></div>{/if}
    {#if files.length}
      <p class="hint">{t(files.length < 2 ? 'join.more' : 'join.order')}</p>
      <ol class="list">
        {#each files as { id: key, file }, index (key)}
          <li>
            <span class="number">{index + 1}</span>
            <span class="name">{file.name}</span>
            <span class="number">{formatBytes(file.size)}</span>
            <span class="buttons">
              <button type="button" class="icon-button" disabled={index === 0} aria-label={t('gif.moveUp', { name: file.name })} onclick={() => move(index, -1)}><Icon name="arrow_up" /></button>
              <button type="button" class="icon-button" disabled={index === files.length - 1} aria-label={t('gif.moveDown', { name: file.name })} onclick={() => move(index, 1)}><Icon name="arrow_down" /></button>
              <button type="button" class="icon-button" aria-label={t('files.remove', { name: file.name })} onclick={() => files.splice(index, 1)}><Icon name="cross" /></button>
            </span>
          </li>
        {/each}
      </ol>
    {/if}
    {#if result}
      <section class="panel" aria-labelledby="{id}-result">
        <h2 id="{id}-result">{t('preview.result')}</h2>
        {#if kind === 'audio'}
          <audio src={url} controls bind:duration></audio>
        {:else}
          <!-- svelte-ignore a11y_media_has_caption -->
          <div class="sunken screen"><video src={url} controls playsinline bind:duration></video></div>
        {/if}
        <div class="toolbar">
          <span>{#if Number.isFinite(duration) && duration}{formatTime(duration)} · {/if}{formatBytes(result.blob.size)}</span>
          <button type="button" class="end primary" onclick={() => save(result!.blob, `${t('join.fileName')}.${result!.extension}`)}><Icon name="disk" />{t('files.save')}</button>
        </div>
      </section>
    {/if}
  </div>
  <div class="tool-options">
    <fieldset>
      <legend>{t('options.format')}</legend>
      <div class="fields">
        {#if kind === 'audio'}
          <select bind:value={options.audio} aria-label={t('options.format')}>
            {#each ['mp3', 'wav', 'flac', 'ogg', 'opus', 'm4a'] as const as format (format)}<option value={format}>{t(`audio.formats.${format}`)}</option>{/each}
          </select>
          <Slider label={t('join.gap')} bind:value={options.gap} min={0} max={10} step={0.5} unit={t('audio.seconds')} />
        {:else}
          <select bind:value={options.video} aria-label={t('options.format')}>
            {#each ['mp4', 'mkv', 'mov'] as const as format (format)}<option value={format}>{t(`video.formats.${format}`)}</option>{/each}
          </select>
          <Slider label={t('options.quality')} bind:value={options.quality} min={1} max={100} />
          <span class="hint">{t('join.videoHint')}</span>
        {/if}
      </div>
    </fieldset>
  </div>
</div>

<style>
  .toolbar :global(.zone) {
    flex: 1;
  }

  progress {
    inline-size: 8rem;
  }

  li {
    display: flex;
    align-items: center;
    gap: .6rem;
    padding: .2rem .4rem;
  }

  li + li {
    border-block-start: 1px solid var(--silver);
  }

  .name {
    flex: 1;
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }

  .buttons {
    white-space: nowrap;
  }

  .panel {
    display: grid;
    gap: .4rem;
    padding: .35rem;
  }

  h2 {
    font-size: .9375rem;
  }

  audio {
    inline-size: 100%;
  }

  .screen {
    display: grid;
    place-items: center;
    background: black;
  }

  video {
    max-inline-size: 100%;
    max-block-size: calc(var(--view) * .75);
  }
</style>
