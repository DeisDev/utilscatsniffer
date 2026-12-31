<script lang="ts">
  import { onMount } from 'svelte';
  import { save } from '../lib/files';
  import { formatBytes, formatTime, t } from '../lib/i18n';
  import { audio, videos } from '../lib/lists';
  import { remember } from '../lib/remember.svelte';
  import Icon from './Icon.svelte';

  let { kind }: { kind: 'audio' | 'video' } = $props();
  const id = $props.id();
  const canShare = typeof navigator !== 'undefined' && !!navigator.mediaDevices && 'getDisplayMedia' in navigator.mediaDevices;
  let options = $state({ source: canShare ? 'screen' : 'camera', microphone: false, clean: true });
  // svelte-ignore state_referenced_locally
  remember(`record-${kind}`, () => options, (saved) => Object.assign(options, saved, canShare ? {} : { source: 'camera' }));

  let recorder = $state.raw<MediaRecorder>();
  let stream = $state.raw<MediaStream>();
  let live = $state<HTMLVideoElement>();
  let paused = $state(false);
  let seconds = $state(0);
  let level = $state(0);
  let error = $state('');
  let result = $state.raw<File>();
  let url = $state('');
  let release = () => {};

  onMount(() => () => {
    recorder?.stop();
    release();
  });

  $effect(() => {
    if (!result) return;
    const address = URL.createObjectURL(result);
    url = address;
    return () => URL.revokeObjectURL(address);
  });

  $effect(() => {
    if (live && stream) live.srcObject = stream;
  });

  const voice = () => navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: options.clean, noiseSuppression: options.clean, autoGainControl: options.clean } });

  /** Everything to record, with several sounds mixed into one. */
  async function sources(): Promise<{ video: MediaStreamTrack[]; sounds: MediaStream[] }> {
    if (kind === 'audio') return { video: [], sounds: [await voice()] };
    if (options.source === 'camera') {
      const camera = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: true });
      return { video: camera.getVideoTracks(), sounds: [camera] };
    }
    const screen = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 30 } }, audio: true });
    try {
      return { video: screen.getVideoTracks(), sounds: [screen, ...(options.microphone ? [await voice()] : [])] };
    } catch (reason) {
      for (const track of screen.getTracks()) track.stop();
      throw reason;
    }
  }

  async function start() {
    error = '';
    result = undefined;
    let found;
    try {
      found = await sources();
    } catch {
      error = t(kind === 'audio' ? 'record.noMicrophone' : 'record.refused');
      return;
    }
    const { video, sounds } = found;
    const mixer = new AudioContext();
    const mix = mixer.createMediaStreamDestination();
    const meter = new AnalyserNode(mixer, { fftSize: 1024 });
    const heard = sounds.filter((sound) => sound.getAudioTracks().length);
    for (const sound of heard) {
      const source = mixer.createMediaStreamSource(sound);
      source.connect(mix);
      source.connect(meter);
    }
    stream = new MediaStream([...video, ...(heard.length ? mix.stream.getAudioTracks() : [])]);

    const types = kind === 'audio' ? ['audio/webm;codecs=opus', 'audio/mp4'] : ['video/mp4;codecs=avc1.640033,mp4a.40.2', 'video/webm;codecs=vp9,opus', 'video/mp4', 'video/webm'];
    const mimeType = types.find((type) => MediaRecorder.isTypeSupported(type));
    const parts: Blob[] = [];
    const made = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 192000, videoBitsPerSecond: 8e6 });
    made.ondataavailable = ({ data }) => data.size && parts.push(data);
    made.onstop = () => {
      release();
      const type = made.mimeType.split(';')[0]!;
      const ending = type.endsWith('mp4') ? (kind === 'audio' ? 'm4a' : 'mp4') : 'webm';
      if (parts.length) result = new File(parts, `${t('record.fileName')}.${ending}`, { type });
    };
    // The browser has its own button that ends sharing.
    for (const track of video) track.onended = () => made.state !== 'inactive' && made.stop();

    const samples = new Float32Array(meter.fftSize);
    let last = performance.now();
    seconds = 0;
    const timer = setInterval(() => {
      const now = performance.now();
      if (made.state === 'recording') seconds += (now - last) / 1000;
      last = now;
      meter.getFloatTimeDomainData(samples);
      level = Math.min(1, Math.max(...samples.map(Math.abs)));
    }, 100);
    release = () => {
      clearInterval(timer);
      for (const track of [...video, ...sounds.flatMap((sound) => sound.getTracks())]) track.stop();
      void mixer.close();
      stream = recorder = undefined;
      paused = false;
      release = () => {};
    };
    // Finished parts can move from memory to the disk.
    made.start(1000);
    recorder = made;
  }

  function pause() {
    if (paused) recorder!.resume();
    else recorder!.pause();
    paused = !paused;
  }

  function convert() {
    (kind === 'audio' ? audio : videos).add([result!]);
    location.hash = 'convert';
  }

  function leaving(event: BeforeUnloadEvent) {
    if (recorder) event.preventDefault();
  }
</script>

<svelte:window onbeforeunload={leaving} />

<div class="tool-grid">
  <div class="tool-main">
    {#if error}<div class="note" role="alert"><Icon name="exclamation" /><span>{error}</span></div>{/if}
    <section class="panel" aria-label={t('record.tab')}>
      {#if recorder}
        <!-- svelte-ignore a11y_media_has_caption -->
        {#if kind === 'video'}<div class="sunken screen"><video bind:this={live} autoplay muted playsinline></video></div>{/if}
        <div class="field">
          <span id="{id}-level">{t('record.level')}</span>
          <meter value={level} aria-labelledby="{id}-level"></meter>
        </div>
        <div class="toolbar">
          <span role="timer">{t(paused ? 'record.paused' : 'record.running', { time: formatTime(seconds) })}</span>
          <button type="button" class="end" onclick={pause}>{t(paused ? 'record.resume' : 'record.pause')}</button>
          <button type="button" class="primary" onclick={() => recorder!.stop()}>{t('files.stop')}</button>
        </div>
      {:else}
        {#if result}
          {#if kind === 'video'}
            <!-- svelte-ignore a11y_media_has_caption -->
            <div class="sunken screen"><video src={url} controls playsinline></video></div>
          {:else}
            <audio src={url} controls></audio>
          {/if}
          <div class="toolbar">
            <span>{formatTime(seconds)} · {formatBytes(result.size)}</span>
            <div class="end toolbar">
              <button type="button" onclick={convert}>{t('record.convert')}</button>
              <button type="button" class="primary" onclick={() => save(result!, result!.name)}><Icon name="disk" />{t('files.save')}</button>
            </div>
          </div>
        {:else}
          <p>{t(kind === 'audio' ? 'record.audioIntro' : options.source === 'screen' ? 'record.screenIntro' : 'record.cameraIntro')}</p>
        {/if}
        <div class="toolbar"><button type="button" class={{ primary: !result }} onclick={start}>{t(result ? 'record.again' : 'record.start')}</button></div>
      {/if}
    </section>
  </div>
  <div class="tool-options">
    <fieldset disabled={!!recorder}>
      <legend>{t('options.title')}</legend>
      <div class="fields">
        {#if kind === 'video'}
          <div class="field">
            <label for="{id}-source">{t('record.source')}</label>
            <select id="{id}-source" bind:value={options.source}>
              {#if canShare}<option value="screen">{t('record.screen')}</option>{/if}
              <option value="camera">{t('record.camera')}</option>
            </select>
          </div>
          {#if options.source === 'screen'}<label class="check"><input type="checkbox" bind:checked={options.microphone} /> {t('record.microphone')}</label>{/if}
        {/if}
        {#if kind === 'audio' || (options.source === 'screen' && options.microphone)}
          <label class="check"><input type="checkbox" bind:checked={options.clean} aria-describedby="{id}-clean" /> {t('record.clean')}</label>
          <span class="hint" id="{id}-clean">{t('record.cleanHint')}</span>
        {/if}
      </div>
    </fieldset>
  </div>
</div>

<style>
  .panel {
    display: grid;
    gap: .6rem;
    padding: .6rem;
  }

  .screen {
    display: grid;
    place-items: center;
    background: black;
  }

  video {
    max-inline-size: 100%;
    max-block-size: calc(var(--view) * .8);
  }

  audio,
  meter {
    inline-size: 100%;
  }
</style>
