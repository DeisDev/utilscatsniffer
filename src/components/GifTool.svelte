<script lang="ts">
  import { rename, type Tool } from '../lib/files';
  import { t } from '../lib/i18n';
  import type { ImageResult } from '../lib/image-options';
  import type { Job } from '../lib/jobs.svelte';
  import { clips, gifs as list } from '../lib/lists';
  import AnimationFields from './AnimationFields.svelte';
  import Compare from './Compare.svelte';
  import FileJobs from './FileJobs.svelte';
  import GifFromPictures from './GifFromPictures.svelte';
  import GifFromVideo from './GifFromVideo.svelte';
  import Tabs from './Tabs.svelte';

  let tab = $state('compress');
  let auto = $state(true);

  const nameFor = (job: Job<ImageResult, undefined>) => rename(job.file.name, job.result?.format ?? 'gif');

  /** Videos have a tab of their own here. */
  function elsewhere(tool: Tool, files: File[]) {
    if (tool !== 'video') return false;
    clips.add(files);
    tab = 'video';
    return true;
  }

  function detail({ result }: Job<ImageResult, undefined>) {
    if (!result) return undefined;
    return [t('images.dimensions', { width: result.width, height: result.height }), t('gif.frames', { count: result.frames })].join(' · ');
  }
</script>

<Tabs
  label={t('tools.gif.title')}
  bind:selected={tab}
  tabs={[
    { id: 'compress', label: t('gif.tabCompress') },
    { id: 'video', label: t('gif.tabVideo') },
    { id: 'pictures', label: t('gif.tabPictures') },
  ]}
>
  {#if tab === 'compress'}
    <FileJobs tool="gif" {list} accepts={['gif', 'images']} bind:auto {nameFor} {detail} {elsewhere} warning={({ result }) => (result?.fits ? undefined : t('options.missed'))}>
      {#snippet preview(job)}
        <Compare name={job.file.name} original={job.file} result={job.result?.blob} width={job.result?.width ?? 0} height={job.result?.height ?? 0} />
      {/snippet}
      {#snippet options()}
        <AnimationFields bind:options={list.options} />
      {/snippet}
    </FileJobs>
  {:else if tab === 'video'}
    <GifFromVideo />
  {:else}
    <GifFromPictures />
  {/if}
</Tabs>
