<script lang="ts">
  import { rename } from '../lib/files';
  import { t } from '../lib/i18n';
  import type { ImageResult } from '../lib/image-options';
  import type { Job } from '../lib/jobs.svelte';
  import { clips as list } from '../lib/lists';
  import type { Range } from '../lib/audio-options';
  import AnimationFields from './AnimationFields.svelte';
  import FileJobs from './FileJobs.svelte';
  import Slider from './Slider.svelte';
  import VideoPreview from './VideoPreview.svelte';

  const nameFor = (job: Job<ImageResult, Range>) => rename(job.file.name, job.result?.format ?? 'gif');
</script>

<FileJobs
  tool="video"
  {list}
  accepts={['video']}
  {nameFor}
  detail={({ result }) => result && [t('images.dimensions', { width: result.width, height: result.height }), t('gif.frames', { count: result.frames })].join(' · ')}
  warning={({ result }) => (result?.fits ? undefined : t('options.missed'))}
>
  {#snippet preview(job)}
    <VideoPreview {job} picture />
  {/snippet}
  {#snippet options()}
    <fieldset>
      <legend>{t('gif.playback')}</legend>
      <Slider label={t('gif.fps')} bind:value={list.options.clipFps} min={1} max={30} />
    </fieldset>
    <AnimationFields bind:options={list.options} timed={false} />
  {/snippet}
</FileJobs>
