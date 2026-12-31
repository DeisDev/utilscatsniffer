<script lang="ts">
  import { codeKinds, makeCode, wifiText, type CodeOptions } from '../lib/codes';
  import { save } from '../lib/files';
  import { t } from '../lib/i18n';
  import { remember } from '../lib/remember.svelte';
  import Icon from './Icon.svelte';

  const id = $props.id();
  let content = $state<'text' | 'wifi'>('text');
  let text = $state('');
  let wifi = $state({ name: '', password: '', hidden: false });
  let options = $state<CodeOptions>({ kind: 'QRCode', level: 'M', border: true, size: 1000 });
  remember('code', () => options, (saved) => Object.assign(options, saved));
  let made = $state.raw<Awaited<ReturnType<typeof makeCode>>>();
  let failed = $state(false);
  let copied = $state(false);
  let url = $state('');

  const full = $derived(content === 'text' ? text : wifi.name && wifiText(wifi.name, wifi.password, wifi.hidden));
  const square = $derived(['QRCode', 'DataMatrix', 'Aztec', 'PDF417'].includes(options.kind));

  $effect(() => {
    const [value, settings] = [full, $state.snapshot(options)];
    let current = true;
    copied = false;
    if (!value) {
      made = undefined;
      failed = false;
      return;
    }
    // Waits for a pause in typing.
    const timer = setTimeout(async () => {
      const result = await makeCode(value, settings).catch(() => undefined);
      if (current) [made, failed] = [result, !result];
    }, 120);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  });

  $effect(() => {
    if (!made) return;
    const address = URL.createObjectURL(made.png);
    url = address;
    return () => URL.revokeObjectURL(address);
  });

  async function copy() {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': made!.png })]);
    copied = true;
  }
</script>

<div class="tool-grid">
  <div class="tool-main">
    {#if content === 'text'}
      <div class="field">
        <label for="{id}-text">{t('codes.text')}</label>
        <textarea id="{id}-text" rows="3" bind:value={text} aria-invalid={failed} aria-describedby={failed ? `${id}-failed` : undefined}></textarea>
      </div>
    {:else}
      <div class="field">
        <label for="{id}-name">{t('codes.wifiName')}</label>
        <input id="{id}-name" type="text" autocomplete="off" spellcheck="false" bind:value={wifi.name} />
      </div>
      <div class="field">
        <label for="{id}-password">{t('codes.wifiPassword')}</label>
        <input id="{id}-password" type="text" autocomplete="off" spellcheck="false" bind:value={wifi.password} />
      </div>
      <label class="check"><input type="checkbox" bind:checked={wifi.hidden} /> {t('codes.wifiHidden')}</label>
    {/if}
    {#if failed}<div class="note" role="alert" id="{id}-failed"><Icon name="exclamation" /><span>{t(square ? 'codes.tooLong' : `codes.rules.${options.kind as 'EAN13'}`)}</span></div>{/if}
    <div class="sunken result">
      {#if made}<img src={url} alt={t('codes.picture', { text: full })} />{:else}<p>{t('codes.empty')}</p>{/if}
    </div>
    <div class="toolbar">
      <button type="button" class="primary" disabled={!made} onclick={() => save(made!.png, 'code.png')}><Icon name="disk" />{t('codes.savePng')}</button>
      <button type="button" disabled={!made} onclick={() => save(made!.svg, 'code.svg')}><Icon name="disk" />{t('codes.saveSvg')}</button>
      <button type="button" disabled={!made} onclick={copy}>{t(copied ? 'checksums.copied' : 'codes.copy')}</button>
    </div>
  </div>
  <div class="tool-options">
    <fieldset>
      <legend>{t('options.title')}</legend>
      <div class="fields">
        <div class="field">
          <label for="{id}-content">{t('codes.content')}</label>
          <select id="{id}-content" bind:value={content} onchange={() => { if (content === 'wifi') options.kind = 'QRCode'; }}>
            <option value="text">{t('codes.contentText')}</option>
            <option value="wifi">{t('codes.contentWifi')}</option>
          </select>
        </div>
        {#if content === 'text'}
          <div class="field">
            <label for="{id}-kind">{t('codes.kind')}</label>
            <select id="{id}-kind" bind:value={options.kind}>
              {#each codeKinds as kind (kind)}<option value={kind}>{t(`codes.kinds.${kind}`)}</option>{/each}
            </select>
          </div>
        {/if}
        {#if options.kind === 'QRCode'}
          <div class="field">
            <label for="{id}-level">{t('codes.level')}</label>
            <select id="{id}-level" bind:value={options.level}>
              {#each ['L', 'M', 'Q', 'H'] as const as level (level)}<option value={level}>{t(`codes.levels.${level}`)}</option>{/each}
            </select>
          </div>
        {/if}
        <div class="field">
          <label for="{id}-size">{t('codes.size')}</label>
          <select id="{id}-size" bind:value={options.size}>
            {#each [250, 500, 1000, 2000, 4000] as size (size)}<option value={size}>{t('codes.pixels', { count: size })}</option>{/each}
          </select>
        </div>
        <label class="check"><input type="checkbox" bind:checked={options.border} aria-describedby="{id}-border" /> {t('codes.border')}</label>
        <span class="hint" id="{id}-border">{t('codes.borderHint')}</span>
      </div>
    </fieldset>
  </div>
</div>

<style>
  .result {
    display: grid;
    place-items: center;
    min-block-size: 16rem;
    padding: 1rem;
  }

  img {
    max-inline-size: 100%;
    max-block-size: calc(var(--view) * .7);
    image-rendering: pixelated;
  }

  textarea {
    resize: vertical;
  }
</style>
