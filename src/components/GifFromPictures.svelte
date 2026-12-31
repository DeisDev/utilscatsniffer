<script lang="ts">
  import { onMount } from 'svelte';
  import { accept, filesFrom, save } from '../lib/files';
  import { formatBytes, t } from '../lib/i18n';
  import { picturesToAnimation } from '../lib/images';
  import { animationDefaults, type ImageResult } from '../lib/image-options';
  import { explain } from '../lib/jobs.svelte';
  import { remember } from '../lib/remember.svelte';
  import AnimationFields from './AnimationFields.svelte';
  import Icon from './Icon.svelte';
  import Slider from './Slider.svelte';

  interface Picture {
    id: number;
    file: File;
    url: string;
  }
  let pictures = $state<Picture[]>([]);
  let options = $state(structuredClone(animationDefaults));
  let seconds = $state(0.5);
  remember('gif-pictures', () => ({ ...options, seconds }), ({ seconds: saved = seconds, ...rest }) => {
    Object.assign(options, rest);
    seconds = saved;
  });
  let progress = $state<number>();
  let error = $state('');
  let result = $state.raw<ImageResult>();
  let resultUrl = $state('');
  let input: HTMLInputElement;
  let controller: AbortController | undefined;
  let next = 0;

  onMount(() => () => {
    controller?.abort();
    pictures.forEach(({ url }) => URL.revokeObjectURL(url));
  });

  $effect(() => {
    const url = result ? URL.createObjectURL(result.blob) : '';
    resultUrl = url;
    return () => URL.revokeObjectURL(url);
  });

  function add(files: File[]) {
    // Numbered files usually belong in number order.
    const sorted = files.toSorted((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    pictures.push(...sorted.map((file) => ({ id: next++, file, url: URL.createObjectURL(file) })));
  }

  function move(index: number, by: number) {
    const [picture] = pictures.splice(index, 1);
    pictures.splice(index + by, 0, picture!);
  }

  async function make() {
    controller = new AbortController();
    progress = 0;
    error = '';
    try {
      result = await picturesToAnimation(
        pictures.map(({ file }) => file),
        seconds * 1000,
        $state.snapshot(options),
        { signal: controller.signal, onProgress: (value) => (progress = value) },
      );
      if (!result.fits) error = t('options.missed');
    } catch (reason) {
      if (!controller.signal.aborted) error = explain(reason);
    } finally {
      progress = undefined;
    }
  }

  async function drop(event: DragEvent) {
    event.preventDefault();
    if (event.dataTransfer) add(await filesFrom(event.dataTransfer));
  }
</script>

<svelte:window ondragover={(event) => event.preventDefault()} ondrop={drop} onpaste={(event) => add([...(event.clipboardData?.files ?? [])])} />
<input bind:this={input} type="file" multiple hidden accept="{accept('images', 'gif')},image/*" onchange={() => { add([...input.files!]); input.value = ''; }} />

<div class="tool-grid">
  <div class="tool-main">
    <div class="toolbar">
      <button type="button" class={{ primary: !pictures.length }} onclick={() => input.click()}><Icon name="add" />{t('files.add')}</button>
      {#if pictures.length}
        <button type="button" onclick={() => { pictures.forEach(({ url }) => URL.revokeObjectURL(url)); pictures = []; }}><Icon name="cross" />{t('files.clear')}</button>
        <div class="end toolbar">
          {#if progress === undefined}
            <button type="button" class="primary" onclick={make}>{options.format === 'gif' ? t('gif.make') : t('gif.makeWebp')}</button>
          {:else}
            <progress value={progress} aria-label={t('files.working')}></progress>
            <button type="button" onclick={() => controller?.abort()}>{t('files.stop')}</button>
          {/if}
        </div>
      {/if}
    </div>
    {#if error}<div class="note" role="alert"><Icon name="error" /><span>{error}</span></div>{/if}
    {#if pictures.length}
      <p class="hint">{t('gif.order')}</p>
      <ol class="sunken strip">
        {#each pictures as { id, file, url }, index (id)}
          <li>
            <img src={url} alt={file.name} loading="lazy" />
            <span class="name">{file.name}</span>
            <span class="buttons">
              <button type="button" class="icon-button" disabled={index === 0} aria-label={t('gif.moveUp', { name: file.name })} onclick={() => move(index, -1)}><Icon name="arrow_left" /></button>
              <button type="button" class="icon-button" disabled={index === pictures.length - 1} aria-label={t('gif.moveDown', { name: file.name })} onclick={() => move(index, 1)}><Icon name="arrow_right" /></button>
              <button type="button" class="icon-button" aria-label={t('files.remove', { name: file.name })} onclick={() => { URL.revokeObjectURL(url); pictures.splice(index, 1); }}><Icon name="cross" /></button>
            </span>
          </li>
        {/each}
      </ol>
    {:else}
      <button type="button" class="empty" onclick={() => input.click()}><strong>{t('files.dropHere')}</strong><span>{t('files.dropOr')}</span></button>
    {/if}
    {#if result}
      <figure class="panel">
        <div class="sunken result"><img src={resultUrl} alt={t('preview.result')} /></div>
        <figcaption class="toolbar">
          <span>{t('images.dimensions', { width: result.width, height: result.height })} · {t('gif.frames', { count: result.frames })} · {formatBytes(result.blob.size)}</span>
          <button type="button" class="end primary" onclick={() => save(result!.blob, `${t('gif.fileName')}.${result!.format}`)}><Icon name="disk" />{t('files.save')}</button>
        </figcaption>
      </figure>
    {/if}
  </div>
  <div class="tool-options">
    <fieldset>
      <legend>{t('gif.playback')}</legend>
      <Slider label={t('gif.frameTime')} bind:value={seconds} min={0.02} max={5} step={0.01} unit={t('gif.seconds')} />
    </fieldset>
    <AnimationFields bind:options timed={false} />
  </div>
</div>

<style>
  .strip {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(8.5rem, 1fr));
    gap: .5rem;
    overflow: auto;
    max-block-size: 24rem;
    padding: .5rem;
  }

  li {
    display: grid;
    gap: .2rem;
    justify-items: center;
  }

  li img {
    inline-size: 100%;
    block-size: 6rem;
    object-fit: contain;
    background: #e4e4e4;
  }

  .name {
    overflow: hidden;
    max-inline-size: 100%;
    font-size: .8125rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .empty {
    display: grid;
    place-content: center;
    gap: .5rem;
    min-block-size: 16rem;
    background: var(--paper);
    box-shadow: var(--sunken);
  }

  .empty strong {
    font-size: 1.25rem;
  }

  progress {
    inline-size: 8rem;
  }

  .result {
    display: grid;
    place-items: center;
  }

  .result img {
    max-inline-size: 100%;
    max-block-size: 26rem;
  }

  figcaption {
    padding: .35rem;
  }
</style>
