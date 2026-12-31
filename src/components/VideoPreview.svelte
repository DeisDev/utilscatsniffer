<script lang="ts" generics="R extends { blob: Blob }">
  import { cuesOf, loadCues } from '../lib/burn';
  import { accept } from '../lib/files';
  import { t } from '../lib/i18n';
  import { explain, type Job } from '../lib/jobs.svelte';
  import { detailsOf, videos } from '../lib/lists';
  import { writeSubtitles } from '../lib/subtitles';
  import type { VideoExtra } from '../lib/video-options';
  import Icon from './Icon.svelte';
  import RangeFields from './RangeFields.svelte';

  /** `picture` results are animated images instead of videos. */
  let { job, picture = false }: { job: Job<R, VideoExtra>; picture?: boolean } = $props();
  const id = $props.id();

  let source = $state('');
  let result = $state('');
  let playable = $state(true);
  let duration = $state(0);
  let player = $state<HTMLVideoElement>();
  let input = $state<HTMLInputElement>();
  let captions = $state('');
  let problem = $state('');
  const copying = $derived(videos.options.mode === 'copy');

  async function addSubtitles(file?: File) {
    if (!file) return;
    problem = '';
    try {
      job.extra.subtitles = await loadCues(file);
    } catch (reason) {
      problem = explain(reason);
    }
  }

  $effect(() => {
    const id = job.extra.subtitles;
    if (!id) return;
    const url = URL.createObjectURL(new Blob([writeSubtitles(cuesOf(id), 'vtt')], { type: 'text/vtt' }));
    captions = url;
    return () => {
      captions = '';
      URL.revokeObjectURL(url);
    };
  });

  $effect(() => {
    const url = URL.createObjectURL(job.file);
    source = url;
    return () => URL.revokeObjectURL(url);
  });

  $effect(() => {
    const url = job.result ? URL.createObjectURL(job.result.blob) : '';
    result = url;
    return () => URL.revokeObjectURL(url);
  });

  $effect(() => {
    detailsOf(job.file).then((details) => (duration = details.duration), () => {});
  });
</script>

<section class="panel" aria-labelledby="{id}-title">
  <h2 id="{id}-title">{t('preview.title')}</h2>
  <div class={['pair', { both: result }]}>
    <figure>
      <div class="screen sunken">
        {#if playable}
          <!-- svelte-ignore a11y_media_has_caption -->
          <video bind:this={player} src={source || undefined} controls playsinline preload="metadata" onerror={() => (playable = false)}>
            {#if captions}<track default src={captions} label={t('video.subtitles')} />{/if}
          </video>
        {:else}
          <p>{t('preview.none')}</p>
        {/if}
      </div>
      <figcaption>{t('preview.original')}</figcaption>
    </figure>
    {#if result}
      <figure>
        <div class="screen sunken">
          {#if picture}
            <img src={result} alt="{t('preview.result')}: {job.file.name}" />
          {:else}
            <!-- svelte-ignore a11y_media_has_caption -->
            <video src={result} controls playsinline preload="metadata"></video>
          {/if}
        </div>
        <figcaption>{t('preview.result')}</figcaption>
      </figure>
    {/if}
  </div>
  <fieldset>
    <legend>{t('audio.trim')}</legend>
    <RangeFields bind:range={job.extra} {duration} current={playable && player ? () => player!.currentTime : undefined} />
  </fieldset>
  {#if !picture}
    <fieldset>
      <legend>{t('video.subtitles')}</legend>
      <input bind:this={input} type="file" hidden accept={accept('subtitles')} onchange={() => { void addSubtitles(input!.files![0]); input!.value = ''; }} />
      <div class="toolbar">
        <button type="button" onclick={() => input!.click()}>{t('video.addSubtitles')}</button>
        {#if job.extra.subtitles}
          {const name = $derived(job.extra.subtitles.replace(/^\d+\//, ''))}
          <span class="name">{name}</span>
          <button type="button" class="icon-button" aria-label={t('files.remove', { name })} onclick={() => (job.extra.subtitles = undefined)}><Icon name="cross" /></button>
        {/if}
      </div>
      {#if problem}<p role="alert">{problem}</p>{/if}
      <p class="hint">{t(copying && job.extra.subtitles ? 'video.subtitlesCopy' : 'video.subtitlesHint')}</p>
    </fieldset>
  {/if}
</section>

<style>
  .panel {
    display: grid;
    gap: .4rem;
    padding: .35rem;
  }

  h2 {
    font-size: .9375rem;
  }

  .pair {
    display: grid;
    gap: .5rem;
  }

  @media (min-width: 40rem) {
    .both {
      grid-template-columns: 1fr 1fr;
    }
  }

  .screen {
    display: grid;
    place-items: center;
    min-block-size: 9rem;
    background: black;
  }

  .name {
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }

  .screen p {
    color: white;
  }

  video,
  img {
    display: block;
    max-inline-size: 100%;
    max-block-size: calc(var(--view) * .75);
  }

  figcaption {
    font-size: .8125rem;
  }
</style>
