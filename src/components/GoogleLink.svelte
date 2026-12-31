<script lang="ts">
  import { fetchGoogle, parseGoogle } from '../lib/google';
  import { sendTo } from '../lib/handoff.svelte';
  import { t } from '../lib/i18n';
  import { explain } from '../lib/jobs.svelte';
  import type { OfficeKind } from '../lib/office-options';
  import { CodedError } from '../lib/rpc';
  import Icon from './Icon.svelte';

  let { kind, onfile }: { kind: OfficeKind; onfile: (file: File) => void } = $props();
  const id = $props.id();
  let text = $state('');
  let busy = $state(false);
  let error = $state('');
  /** Where to get a private file by hand. */
  let direct = $state('');

  async function open(event: SubmitEvent) {
    event.preventDefault();
    error = direct = '';
    const link = parseGoogle(text);
    if (!link) {
      error = t('office.googleInvalid');
      return;
    }
    busy = true;
    try {
      const file = await fetchGoogle(link);
      text = '';
      if (link.tool === kind) onfile(file);
      else sendTo(link.tool, [file]);
    } catch (reason) {
      error = explain(reason);
      if (reason instanceof CodedError && reason.code === 'googlePrivate') direct = link.url;
    } finally {
      busy = false;
    }
  }
</script>

<form class="google" onsubmit={open} novalidate>
  <label for="{id}-link">{t('office.google')}</label>
  <div class="row">
    <input id="{id}-link" type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://docs.google.com/…" bind:value={text} aria-invalid={!!error} aria-describedby={error ? `${id}-error` : undefined} />
    <button type="submit" disabled={busy || !text.trim()}><Icon name="link" />{busy ? t('office.googleBusy') : t('office.googleOpen')}</button>
  </div>
  {#if error}
    <div class="note" role="alert" id="{id}-error">
      <Icon name="exclamation" />
      <span>{error}</span>
      {#if direct}<a class="button" href={direct} target="_blank" rel="noopener noreferrer">{t('office.googleDirect')}</a>{/if}
    </div>
  {/if}
</form>

<style>
  .google {
    display: grid;
    gap: .25rem;
  }

  .row {
    display: flex;
    gap: .375rem;
  }

  input {
    flex: 1;
  }

  button {
    flex: none;
  }
</style>
