<script lang="ts">
  import type { AudioAnalysis, Range } from '../lib/audio-options';

  let { analysis, range = $bindable() }: { analysis: AudioAnalysis; range: Range } = $props();

  let canvas: HTMLCanvasElement;
  let width = $state(0);
  let edge: 'start' | 'end' | undefined;
  const end = $derived(range.end || analysis.duration);
  const height = $derived(width > 700 ? 160 : 96);

  $effect(() => {
    if (!width) return;
    const ratio = devicePixelRatio;
    canvas.width = Math.round(width * ratio);
    canvas.height = height * ratio;
    const context = canvas.getContext('2d')!;
    context.scale(ratio, ratio);
    const { peaks, duration } = analysis;
    const count = peaks.length / 2;
    const middle = height / 2;
    for (let x = 0; x < width; x++) {
      const from = Math.floor((x / width) * count);
      const to = Math.max(from + 1, Math.floor(((x + 1) / width) * count));
      let [low, high] = [0, 0];
      for (let i = from; i < to; i++) {
        low = Math.min(low, peaks[i * 2]!);
        high = Math.max(high, peaks[i * 2 + 1]!);
      }
      const time = (x / width) * duration;
      context.fillStyle = time >= range.start && time <= end ? '#000080' : '#a0a0a0';
      const top = middle - Math.min(1, high) * (middle - 4);
      context.fillRect(x, top, 1, Math.max(1, middle - Math.max(-1, low) * (middle - 4) - top));
    }
    context.fillStyle = '#800000';
    for (const time of [range.start, end]) {
      const x = Math.min(width - 2, (time / duration) * width);
      context.fillRect(x, 0, 2, height);
    }
  });

  function timeAt(event: PointerEvent) {
    const { left, width: size } = canvas.getBoundingClientRect();
    return Math.min(1, Math.max(0, (event.clientX - left) / size)) * analysis.duration;
  }

  function down(event: PointerEvent) {
    const time = timeAt(event);
    edge = Math.abs(time - range.start) < Math.abs(time - end) ? 'start' : 'end';
    canvas.setPointerCapture(event.pointerId);
    drag(event);
  }

  function drag(event: PointerEvent) {
    if (!edge) return;
    const time = timeAt(event);
    const gap = Math.min(0.05, analysis.duration / 100);
    if (edge === 'start') range = { ...range, start: Math.min(time, end - gap) };
    else range = { ...range, end: time >= analysis.duration ? 0 : Math.max(time, range.start + gap) };
  }
</script>

<div class="sunken" bind:clientWidth={width}>
  <canvas bind:this={canvas} style:height="{height}px" aria-hidden="true" onpointerdown={down} onpointermove={drag} onpointerup={() => (edge = undefined)} onpointercancel={() => (edge = undefined)}></canvas>
</div>

<style>
  canvas {
    display: block;
    inline-size: 100%;
    cursor: ew-resize;
    touch-action: pan-y;
  }
</style>
