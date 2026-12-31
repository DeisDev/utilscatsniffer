<script lang="ts">
  import { audioPool, readable } from '../lib/audio';
  import type { AudioAnalysis, AudioDetails, AudioResult, Range } from '../lib/audio-options';
  import { formatNumber, t } from '../lib/i18n';
  import { explain, type Job } from '../lib/jobs.svelte';
  import RangeFields from './RangeFields.svelte';
  import Waveform from './Waveform.svelte';

  let { job }: { job: Job<AudioResult, Range> } = $props();
  const id = $props.id();

  let details = $state.raw<AudioDetails>();
  let analysis = $state.raw<AudioAnalysis>();
  let error = $state('');
  let source = $state('');
  let result = $state('');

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
    const controller = new AbortController();
    const { signal } = controller;
    (async () => {
      const ready = await readable(job.file, { signal });
      details = ready.details;
      analysis = await audioPool.call('analyze', [ready.file, ready.file.name, 2000], { signal, single: true });
    })().catch((reason) => {
      if (!signal.aborted) error = explain(reason);
    });
    return () => controller.abort();
  });
</script>

<section class="panel" aria-labelledby="{id}-title">
  <h2 id="{id}-title">{t('preview.title')}</h2>
  {#if details}
    <p class="hint">
      {t('audio.details', { codec: details.codec.toUpperCase(), rate: details.rate, channels: t('audio.channelCount', { count: details.channels }) })}{details.bits ? `, ${t('audio.bits', { count: details.bits })}` : ''}
      {#if analysis && Number.isFinite(analysis.loudness)}
        · {t('audio.loudness', { value: formatNumber(analysis.loudness, 1) })} · {t('audio.peak', { value: formatNumber(analysis.peak, 1) })}
      {/if}
    </p>
  {/if}
  {#if analysis}
    <Waveform {analysis} bind:range={job.extra} />
  {:else}
    <div class="sunken wait">{error || t('audio.analyzing')}</div>
  {/if}
  <RangeFields bind:range={job.extra} duration={analysis?.duration ?? details?.duration ?? 0} />
  <div class="players">
    <figure>
      <figcaption>{t('preview.original')}</figcaption>
      <audio src={source || undefined} controls preload="metadata"></audio>
    </figure>
    {#if result}
      <figure>
        <figcaption>{t('preview.result')}</figcaption>
        <audio src={result} controls preload="metadata"></audio>
      </figure>
    {/if}
  </div>
</section>

<style>
  .panel {
    display: grid;
    gap: .5rem;
    padding: .5rem;
  }

  h2 {
    font-size: .9375rem;
  }

  .wait {
    display: grid;
    place-content: center;
    block-size: 100px;
  }

  .players {
    display: flex;
    flex-wrap: wrap;
    gap: .5rem;
  }

  figure {
    flex: 1 1 16rem;
  }

  figcaption {
    font-size: .8125rem;
  }

  audio {
    display: block;
    inline-size: 100%;
    block-size: 2.5rem;
  }
</style>
