<script lang="ts">
  import { onMount } from 'svelte';
  import { readCodes } from '../lib/codes';
  import { accept } from '../lib/files';
  import { t } from '../lib/i18n';
  import FileDrop from './FileDrop.svelte';
  import Icon from './Icon.svelte';

  let found = $state<{ kind: string; text: string; source: string }[]>([]);
  let missed = $state<string[]>([]);
  let busy = $state(false);
  let copied = $state('');
  let error = $state('');
  let stream = $state.raw<MediaStream>();
  let video = $state<HTMLVideoElement>();

  const hasCamera = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
  onMount(() => stop);

  function keep(codes: { kind: string; text: string }[], source: string) {
    for (const code of codes) if (!found.some(({ kind, text }) => kind === code.kind && text === code.text)) found.unshift({ ...code, source });
  }

  async function read(files: File[]) {
    busy = true;
    missed = [];
    error = '';
    for (const file of files) {
      try {
        const codes = await readCodes(file);
        if (codes.length) keep(codes, file.name);
        else missed.push(file.name);
      } catch {
        error = t('codes.unreadable', { name: file.name });
      }
    }
    busy = false;
  }

  function stop() {
    for (const track of stream?.getTracks() ?? []) track.stop();
    stream = undefined;
  }

  async function start() {
    error = '';
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 } } });
    } catch {
      error = t('codes.noCamera');
    }
  }

  $effect(() => {
    if (!stream || !video) return;
    const [player, own] = [video, stream];
    player.srcObject = own;
    let timer: ReturnType<typeof setTimeout>;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    const look = async () => {
      if (player.videoWidth) {
        const scale = Math.min(1, 1280 / Math.max(player.videoWidth, player.videoHeight));
        canvas.width = player.videoWidth * scale;
        canvas.height = player.videoHeight * scale;
        context.drawImage(player, 0, 0, canvas.width, canvas.height);
        const codes = await readCodes(context.getImageData(0, 0, canvas.width, canvas.height)).catch(() => []);
        if (codes.length && stream === own) {
          keep(codes, t('codes.camera'));
          return stop();
        }
      }
      timer = setTimeout(look, 120);
    };
    void look();
    return () => clearTimeout(timer);
  });

  async function copy(text: string) {
    await navigator.clipboard.writeText(text);
    copied = text;
  }

  const link = (text: string) => (/^https?:\/\/\S+$/i.test(text) ? text : undefined);
</script>

<div class="fields">
  {#if stream}
    <!-- svelte-ignore a11y_media_has_caption -->
    <video class="sunken" bind:this={video} autoplay muted playsinline></video>
    <div class="toolbar"><button type="button" onclick={stop}>{t('files.stop')}</button><span role="status">{t('codes.looking')}</span></div>
  {:else}
    <div class="toolbar">
      <FileDrop onfiles={read} accept={`${accept('images', 'gif')},image/*`} label={t('codes.add')} prompt={t('codes.drop')} empty={!found.length} />
      {#if hasCamera}<button type="button" onclick={start}><Icon name="camera" />{t('codes.useCamera')}</button>{/if}
      {#if found.length}<button type="button" onclick={() => (found = [])}><Icon name="cross" />{t('files.clear')}</button>{/if}
      {#if busy}<span role="status">{t('files.working')}</span>{/if}
    </div>
  {/if}
  {#if error}<div class="note" role="alert"><Icon name="exclamation" /><span>{error}</span></div>{/if}
  {#each missed as name (name)}<div class="note" role="status"><Icon name="information" /><span>{t('codes.none', { name })}</span></div>{/each}
  {#if found.length}
    <ul class="results">
      {#each found as { kind, text, source } (kind + text)}
        <li class="panel">
          <pre class="sunken">{text}</pre>
          <div class="toolbar">
            <span class="hint">{kind} · {source}</span>
            <span class="end toolbar">
              {#if link(text)}<a class="button" href={link(text)} target="_blank" rel="noopener noreferrer"><Icon name="link" />{t('codes.open')}</a>{/if}
              <button type="button" onclick={() => copy(text)}>{t(copied === text ? 'checksums.copied' : 'checksums.copy')}</button>
            </span>
          </div>
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .toolbar :global(.zone) {
    flex: 1 1 100%;
  }

  video {
    inline-size: 100%;
    max-block-size: var(--view);
    background: black;
  }

  .results {
    display: grid;
    gap: .5rem;
  }

  pre {
    margin: 0 0 .35rem;
    padding: .5rem;
    font: .9375rem/1.4 var(--mono);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
