<script lang="ts">
  import type { Snippet } from 'svelte';
  import { t } from '../lib/i18n';

  interface Props {
    mode: string;
    target: number;
    mayShrink?: boolean;
    /** `apply` changes other settings that the limit calls for. */
    presets?: { label: string; megabytes: number; apply?: () => void }[];
    /** Whether a size can be aimed for with the current format. */
    sizable?: boolean;
    children: Snippet;
  }
  let { mode = $bindable(), target = $bindable(), mayShrink = $bindable(), presets = [], sizable = true, children }: Props = $props();
  const id = $props.id();

  let unit = $state<'MB' | 'KB'>('MB');
  /** Unfinished text, which must not be reformatted while typing. */
  let typing = $state<string>();
  $effect.pre(() => {
    if (target < 0.1 && typing === undefined) unit = 'KB';
  });
  const factor = $derived(unit === 'KB' ? 1000 : 1);

  function type(event: Event & { currentTarget: HTMLInputElement }) {
    const typed = event.currentTarget.valueAsNumber;
    typing = event.currentTarget.value;
    if (typed > 0) target = typed / factor;
  }
</script>

{#if sizable}
  <div class="radios" role="radiogroup" aria-label={t('options.goal')}>
    <label class="check"><input type="radio" name="{id}-mode" value="quality" bind:group={mode} /> {t('options.byQuality')}</label>
    <label class="check"><input type="radio" name="{id}-mode" value="size" bind:group={mode} /> {t('options.bySize')}</label>
  </div>
{/if}
{#if sizable && mode === 'size'}
  <div class="field">
    <label for="{id}-target">{t('options.target')}</label>
    <div class="with-unit">
      <input id="{id}-target" type="number" min="0" step="any" value={typing ?? +(target * factor).toFixed(3)} oninput={type} onchange={() => (typing = undefined)} />
      <select bind:value={unit} aria-label={t('options.targetUnit')}>
        <option value="MB">{t('options.megabytes')}</option>
        <option value="KB">{t('options.kilobytes')}</option>
      </select>
    </div>
  </div>
  {#if presets.length}
    <div class="toolbar" role="group" aria-label={t('options.presets')}>
      {#each presets as preset (preset.label)}
        <button type="button" aria-pressed={target === preset.megabytes} onclick={() => { target = preset.megabytes; unit = 'MB'; preset.apply?.(); }}>
          {preset.label}
        </button>
      {/each}
    </div>
  {/if}
  {#if mayShrink !== undefined}
    <label class="check"><input type="checkbox" bind:checked={mayShrink} aria-describedby="{id}-shrink" /> {t('options.mayShrink')}</label>
    <span class="hint" id="{id}-shrink">{t('options.mayShrinkHint')}</span>
  {/if}
{:else}
  {@render children()}
{/if}

<style>
  select {
    inline-size: 5rem;
  }
</style>
