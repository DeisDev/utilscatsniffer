<script lang="ts">
  import { t } from '../lib/i18n';

  const id = $props.id();
  let dialog: HTMLDialogElement;
  let name = $state('');
  let wrong = $state(false);
  let password = $state('');
  let answer: ((password: string | undefined) => void) | undefined;

  /** Asks for a password. Resolves to nothing when canceled. */
  export function ask(file: string, previousWasWrong: boolean): Promise<string | undefined> {
    name = file;
    wrong = previousWasWrong;
    password = '';
    dialog.returnValue = '';
    dialog.showModal();
    return new Promise((resolve) => (answer = resolve));
  }
</script>

<dialog bind:this={dialog} aria-labelledby="{id}-title" onclose={() => answer?.(dialog.returnValue === 'ok' ? password : undefined)}>
  <h2 class="panel-title" id="{id}-title">{t('pdf.unlockTitle')}</h2>
  <form method="dialog" class="panel-body fields">
    <p>{t('pdf.unlockText', { name })}</p>
    <div class="field">
      <label for="{id}-password">{t('pdf.password')}</label>
      <!-- svelte-ignore a11y_autofocus -->
      <input id="{id}-password" type="password" autocomplete="off" autofocus required bind:value={password} aria-invalid={wrong} aria-describedby={wrong ? `${id}-wrong` : undefined} />
      {#if wrong}<span id="{id}-wrong">{t('errors.wrongPassword')}</span>{/if}
    </div>
    <div class="toolbar">
      <button class="end primary" value="ok">{t('pdf.unlock')}</button>
      <button value="cancel" formnovalidate>{t('pdf.cancel')}</button>
    </div>
  </form>
</dialog>

<style>
  dialog h2 {
    margin: 0;
  }
</style>
