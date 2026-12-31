<script lang="ts">
  import type { Range } from '../lib/audio-options';
  import { formatTime, parseTime, t } from '../lib/i18n';

  interface Props {
    range: Range;
    duration: number;
    /** Reads the player's position, when there is one. */
    current?: () => number;
  }
  let { range = $bindable(), duration, current }: Props = $props();
  const id = $props.id();
  const whole = $derived(range.start === 0 && range.end === 0);

  function set(edge: 'start' | 'end', seconds: number) {
    const value = Math.min(duration || Infinity, Math.max(0, Math.round(seconds * 1000) / 1000));
    if (edge === 'start') {
      const end = range.end || duration || Infinity;
      range = { ...range, start: Math.min(value, Math.max(0, end - 0.05)) };
    } else {
      // Zero stands for the end of the file, which stays right if nothing is cut.
      range = { ...range, end: duration && value >= duration ? 0 : Math.max(value, range.start + 0.05) };
    }
  }

  function type(edge: 'start' | 'end') {
    return (event: Event & { currentTarget: HTMLInputElement }) => {
      const typed = parseTime(event.currentTarget.value);
      if (typed !== undefined) set(edge, typed);
      event.currentTarget.value = shown(edge);
    };
  }

  const shown = (edge: 'start' | 'end') => formatTime(edge === 'start' ? range.start : range.end || duration, 2);
</script>

<div class="range">
  {#each ['start', 'end'] as const as edge (edge)}
    <div class="field">
      <label for="{id}-{edge}">{t(`audio.${edge}`)}</label>
      <div class="with-unit">
        <input id="{id}-{edge}" type="text" inputmode="decimal" autocomplete="off" value={shown(edge)} onchange={type(edge)} />
        {#if current}
          <button type="button" onclick={() => set(edge, current())} aria-label="{t(`audio.${edge}`)}: {t('video.useCurrent')}">
            {t('video.useCurrent')}
          </button>
        {/if}
      </div>
    </div>
  {/each}
  <button type="button" disabled={whole} onclick={() => (range = { ...range, start: 0, end: 0 })}>{t('audio.trimReset')}</button>
</div>

<style>
  .range {
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    gap: .5rem;
  }

  input {
    inline-size: 6.5rem;
  }
</style>
