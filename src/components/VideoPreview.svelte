<script lang="ts" generics="R extends { blob: Blob }">
  import type { Range } from '../lib/audio-options';
  import { t } from '../lib/i18n';
  import type { Job } from '../lib/jobs.svelte';
  import { detailsOf } from '../lib/lists';
  import RangeFields from './RangeFields.svelte';

  /** `picture` results are animated images instead of videos. */
  let { job, picture = false }: { job: Job<R, Range>; picture?: boolean } = $props();
  const id = $props.id();

  let source = $state('');
  let result = $state('');
  let playable = $state(true);
  let duration = $state(0);
  let player = $state<HTMLVideoElement>();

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
          <video bind:this={player} src={source || undefined} controls playsinline preload="metadata" onerror={() => (playable = false)}></video>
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
