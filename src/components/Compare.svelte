<script lang="ts">
  import { t } from '../lib/i18n';

  interface Props {
    original: Blob;
    result?: Blob;
    width: number;
    height: number;
    /** Uses the picture's own size until a result exists. */
    name: string;
  }
  let { original, result, width, height, name }: Props = $props();
  const id = $props.id();

  let split = $state(50);
  let zoom = $state('fit');
  let natural = $state<[number, number]>();
  let failed = $state(false);
  let before = $state('');
  let after = $state('');

  $effect(() => {
    const url = URL.createObjectURL(original);
    before = url;
    failed = false;
    return () => URL.revokeObjectURL(url);
  });

  $effect(() => {
    if (!result) {
      after = '';
      return;
    }
    const url = URL.createObjectURL(result);
    // Swap only once decoded, so the preview does not flash between settings.
    const image = new Image();
    image.src = url;
    let stale = false;
    image.decode().then(() => !stale && (after = url), () => !stale && (after = ''));
    return () => {
      stale = true;
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
  });

  const size = $derived(width ? [width, height] : natural);
  const scale = $derived(zoom === 'fit' ? 0 : Number(zoom));
</script>

<section class="panel" aria-labelledby="{id}-title">
  <div class="head toolbar">
    <h2 id="{id}-title">{t('preview.title')}</h2>
    <label class="end with-unit">
      {t('preview.zoom')}
      <select bind:value={zoom}>
        <option value="fit">{t('preview.fit')}</option>
        {#each [0.5, 1, 2, 4, 8] as step (step)}
          <option value={String(step)}>{step * 100}%</option>
        {/each}
      </select>
    </label>
  </div>
  <div class="view sunken">
    {#if failed && !after}
      <p class="empty">{t('preview.none')}</p>
    {:else}
      <div
        class={['stage', { fit: !scale, pixels: scale > 1 }]}
        style:--split="{after ? split : 100}%"
        style:aspect-ratio={size && `${size[0]} / ${size[1]}`}
        style:--ratio={size && size[0] / size[1]}
        style:--natural={size && `${size[0]}px`}
        style:width={scale && size ? `${size[0] * scale}px` : undefined}
      >
        {#if before}
          <img
            class="before"
            src={before}
            alt="{t('preview.original')}: {name}"
            onload={(event) => (natural = [(event.currentTarget as HTMLImageElement).naturalWidth || 300, (event.currentTarget as HTMLImageElement).naturalHeight || 300])}
            onerror={() => (failed = true)}
          />
        {/if}
        {#if after}
          <img class="after" src={after} alt="{t('preview.result')}: {name}" />
          <div class="line"></div>
          <input type="range" min="0" max="100" step="0.5" bind:value={split} aria-label={t('preview.divider')} />
        {/if}
      </div>
    {/if}
  </div>
  <div class="captions">
    <span>{t('preview.original')}</span>
    <span>{after ? t('preview.result') : t('preview.waiting')}</span>
  </div>
</section>

<style>
  .head {
    padding: .1rem .25rem .35rem;
  }

  h2 {
    font-size: .9375rem;
  }

  .head select {
    inline-size: 5.5rem;
  }

  .view {
    display: grid;
    overflow: auto;
    max-block-size: var(--view);
    padding: 2px;
    background: repeating-conic-gradient(#fff 0 25%, #e4e4e4 0 50%) 0 0 / 16px 16px;
    background-clip: content-box;
  }

  .stage {
    position: relative;
    margin: auto;
  }

  .stage.fit {
    inline-size: min(100%, var(--natural, 100%), calc((var(--view) - .5rem) * var(--ratio, 1)));
  }

  .stage img {
    position: absolute;
    inset: 0;
    inline-size: 100%;
    block-size: 100%;
  }

  .stage:not([style*='aspect-ratio']) {
    min-block-size: 8rem;
  }

  .pixels img {
    image-rendering: pixelated;
  }

  .before {
    clip-path: inset(0 calc(100% - var(--split)) 0 0);
  }

  .after {
    clip-path: inset(0 0 0 var(--split));
  }

  .line {
    position: absolute;
    inset-block: 0;
    left: calc(var(--split) - 2px);
    inline-size: 4px;
    background: var(--silver);
    box-shadow: inset 1px 0 white, inset -1px 0 black;
    pointer-events: none;
  }

  /* The slider covers the picture, so any point can be clicked or dragged. */
  .stage input {
    position: absolute;
    inset: 0;
    block-size: 100%;
    direction: ltr;
    opacity: 0;
    cursor: ew-resize;
    touch-action: pan-y;
  }

  .stage:has(:focus-visible) {
    outline: 2px solid var(--navy);
  }

  .captions {
    display: flex;
    justify-content: space-between;
    padding: .25rem .25rem 0;
    font-size: .8125rem;
  }

  .empty {
    padding: 2rem;
    background: var(--paper);
    text-align: center;
  }
</style>
