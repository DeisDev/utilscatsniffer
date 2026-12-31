<script lang="ts">
  import { audioExtension, audioFormats, depths, lossyAudio, maxBitrate, type AudioFormat, type AudioResult, type Range } from '../lib/audio-options';
  import { rename } from '../lib/files';
  import { t } from '../lib/i18n';
  import type { Job } from '../lib/jobs.svelte';
  import { audio as list } from '../lib/lists';
  import AudioPreview from './AudioPreview.svelte';
  import FileJobs from './FileJobs.svelte';
  import Goal from './Goal.svelte';
  import Slider from './Slider.svelte';

  const id = $props.id();
  const o = $derived(list.options);
  const lossy = $derived(lossyAudio.includes(o.format));
  const rates = [8000, 11025, 16000, 22050, 32000, 44100, 48000, 88200, 96000, 192000];
  const topRate = $derived(({ mp3: 48000, wma: 48000, m4a: 96000 } as Partial<Record<AudioFormat, number>>)[o.format] ?? 192000);

  const nameFor = (job: Job<AudioResult, Range>) => rename(job.file.name, audioExtension(job.result?.format ?? o.format));

  function pickFormat() {
    const available = depths[list.options.format];
    if (available && !available.includes(list.options.depth)) list.options.depth = 's16';
    if (list.options.rate > topRate) list.options.rate = 0;
  }

  function detail({ result }: Job<AudioResult, Range>) {
    if (!result) return undefined;
    const parts = [t('audio.hertz', { count: result.rate }), t('audio.channelCount', { count: result.channels })];
    if (result.bitrate) parts.push(t('audio.kbps', { count: result.bitrate }));
    return parts.join(' · ');
  }

  const warning = ({ result }: Job<AudioResult, Range>) =>
    !result?.fits ? t('options.missed') : result.clipped > 10 ? t('audio.clipped') : undefined;
</script>

<FileJobs tool="audio" {list} accepts={['audio', 'video']} {nameFor} {detail} {warning}>
  {#snippet preview(job)}
    <AudioPreview {job} />
  {/snippet}
  {#snippet options()}
    <fieldset>
      <legend>{t('options.format')}</legend>
      <select bind:value={list.options.format} onchange={pickFormat} aria-label={t('options.format')}>
        {#each audioFormats as format (format)}
          <option value={format}>{t(`audio.formats.${format}`)}</option>
        {/each}
      </select>
    </fieldset>

    {#if lossy}
      <fieldset>
        <legend>{t('options.compression')}</legend>
        <div class="fields">
          <Goal bind:mode={list.options.mode} bind:target={list.options.target}>
            <div class="field">
              <label for="{id}-bitrate">{t('audio.bitrate')}</label>
              <select id="{id}-bitrate" bind:value={list.options.bitrate}>
                {#each [320, 256, 224, 192, 160, 128, 112, 96, 80, 64, 48, 32].filter((b) => b <= (maxBitrate[o.format] ?? 320)) as bitrate (bitrate)}
                  <option value={bitrate}>{t('audio.kbps', { count: bitrate })}</option>
                {/each}
              </select>
            </div>
            {#if o.format === 'mp3'}
              <label class="check"><input type="checkbox" bind:checked={list.options.variable} /> {t('audio.variable')}</label>
            {/if}
          </Goal>
        </div>
      </fieldset>
    {/if}

    <fieldset>
      <legend>{t('audio.samples')}</legend>
      <div class="fields">
        {#if depths[o.format]}
          <div class="field">
            <label for="{id}-depth">{t('audio.depth')}</label>
            <select id="{id}-depth" bind:value={list.options.depth}>
              {#each depths[o.format]! as depth (depth)}<option value={depth}>{t(`audio.depths.${depth}`)}</option>{/each}
            </select>
          </div>
        {/if}
        {#if o.format !== 'opus'}
          <div class="field">
            <label for="{id}-rate">{t('audio.rate')}</label>
            <select id="{id}-rate" bind:value={list.options.rate}>
              <option value={0}>{t('audio.rateKeep')}</option>
              {#each rates.filter((r) => r <= topRate) as rate (rate)}<option value={rate}>{t('audio.hertz', { count: rate })}</option>{/each}
            </select>
          </div>
        {/if}
        <div class="field">
          <label for="{id}-channels">{t('audio.channels')}</label>
          <select id="{id}-channels" bind:value={list.options.channels}>
            <option value={0}>{t('audio.channelsKeep')}</option>
            <option value={1}>{t('audio.mono')}</option>
            <option value={2}>{t('audio.stereo')}</option>
            <option value={3}>{t('audio.left')}</option>
            <option value={4}>{t('audio.right')}</option>
          </select>
        </div>
      </div>
    </fieldset>

    <fieldset>
      <legend>{t('audio.volume')}</legend>
      <div class="fields">
        <div class="field">
          <label for="{id}-normalize">{t('audio.normalize')}</label>
          <select id="{id}-normalize" bind:value={list.options.normalize}>
            <option value="off">{t('audio.normalizeOff')}</option>
            <option value="peak">{t('audio.normalizePeak')}</option>
            <option value="loudness">{t('audio.normalizeLoudness')}</option>
          </select>
        </div>
        {#if o.normalize === 'off'}
          <Slider label={t('audio.gain')} bind:value={list.options.gain} min={-30} max={30} step={0.5} unit={t('audio.decibels')} />
        {:else if o.normalize === 'peak'}
          <Slider label={t('audio.peakTarget')} bind:value={list.options.peakTarget} min={-20} max={0} step={0.1} unit={t('audio.decibels')} />
        {:else}
          <Slider label={t('audio.loudnessTarget')} bind:value={list.options.loudnessTarget} min={-36} max={-5} step={0.5} unit={t('audio.lufs')} hint={t('audio.loudnessHint')} />
        {/if}
      </div>
    </fieldset>

    <details class="panel">
      <summary>{t('options.advanced')}</summary>
      <div class="fields panel-body">
        <Slider label={t('audio.fadeIn')} bind:value={list.options.fadeIn} min={0} max={15} step={0.1} unit={t('audio.seconds')} />
        <Slider label={t('audio.fadeOut')} bind:value={list.options.fadeOut} min={0} max={15} step={0.1} unit={t('audio.seconds')} />
        {#if depths[o.format]}
          <label class="check"><input type="checkbox" bind:checked={list.options.dither} /> {t('audio.dither')}</label>
        {/if}
        <label class="check"><input type="checkbox" bind:checked={list.options.keepTags} /> {t('audio.keepTags')}</label>
      </div>
    </details>
  {/snippet}
</FileJobs>
