<script lang="ts">
  import type { Snippet } from 'svelte';

  interface Props {
    label: string;
    tabs: { id: string; label: string }[];
    selected: string;
    children: Snippet;
  }
  let { label, tabs, selected = $bindable(), children }: Props = $props();
  const id = $props.id();

  function fromAddress() {
    const wanted = location.hash.slice(1);
    if (tabs.some((tab) => tab.id === wanted)) selected = wanted;
  }

  function choose(tab: string) {
    selected = tab;
    history.replaceState(history.state, '', `#${tab}`);
  }

  function move(event: KeyboardEvent) {
    const index = tabs.findIndex((tab) => tab.id === selected);
    const rtl = getComputedStyle(event.currentTarget as Element).direction === 'rtl';
    const step = { ArrowRight: rtl ? -1 : 1, ArrowLeft: rtl ? 1 : -1 }[event.key];
    const next = step ? (index + step + tabs.length) % tabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
    if (next < 0) return;
    event.preventDefault();
    choose(tabs[next]!.id);
    document.getElementById(`${id}-${tabs[next]!.id}`)?.focus();
  }

  $effect(fromAddress);
</script>

<svelte:window onhashchange={fromAddress} />

<div>
  <div class="tabs" role="tablist" aria-label={label} tabindex="-1" onkeydown={move}>
    {#each tabs as tab (tab.id)}
      <button
        type="button"
        role="tab"
        id="{id}-{tab.id}"
        aria-selected={tab.id === selected}
        aria-controls="{id}-panel"
        tabindex={tab.id === selected ? 0 : -1}
        onclick={() => choose(tab.id)}>{tab.label}</button
      >
    {/each}
  </div>
  <div class="tab-panel" role="tabpanel" id="{id}-panel" aria-labelledby="{id}-{selected}">
    {@render children()}
  </div>
</div>
