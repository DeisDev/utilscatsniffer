<script lang="ts">
  interface Props {
    label: string;
    value: number;
    min: number;
    max: number;
    step?: number;
    unit?: string;
    hint?: string;
    disabled?: boolean;
  }
  let { label, value = $bindable(), min, max, step = 1, unit = '', hint, disabled = false }: Props = $props();
  const id = $props.id();

  function type(event: Event & { currentTarget: HTMLInputElement }) {
    const typed = event.currentTarget.valueAsNumber;
    if (Number.isFinite(typed)) value = Math.min(max, Math.max(min, typed));
    event.currentTarget.value = String(value);
  }
</script>

<div class="field">
  <label for={id}>{label}</label>
  <div class="with-unit">
    <input type="range" {min} {max} {step} {disabled} bind:value tabindex="-1" aria-hidden="true" />
    <input class="number" {id} type="number" {min} {max} {step} {disabled} {value} onchange={type} aria-describedby={hint && `${id}-hint`} />
    {#if unit}<span>{unit}</span>{/if}
  </div>
  {#if hint}<span class="hint" id="{id}-hint">{hint}</span>{/if}
</div>

<style>
  .number {
    flex: none !important;
    inline-size: 4.25rem;
  }
</style>
