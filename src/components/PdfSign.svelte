<script lang="ts">
  import type { PDFDocumentProxy } from 'pdfjs-dist';
  import { onMount } from 'svelte';
  import { accept, rename, save } from '../lib/files';
  import { formatBytes, locale, t } from '../lib/i18n';
  import { explain } from '../lib/jobs.svelte';
  import { drawPage, openPdf, pdfPool } from '../lib/pdf';
  import { formFields, type FormField, type Ink } from '../lib/pdf-form';
  import { CodedError } from '../lib/rpc';
  import type { Stamp } from '../workers/pdf.worker';
  import FileDrop from './FileDrop.svelte';
  import Icon from './Icon.svelte';
  import PasswordDialog from './PasswordDialog.svelte';
  import SignatureDialog from './SignatureDialog.svelte';

  /** Something on a page. Sizes are shares of the page as it is shown. */
  interface Item {
    id: number;
    page: number;
    x: number;
    y: number;
    width: number;
    height: number;
    ink?: Ink;
    picture?: { blob: Blob; url: string };
    text?: string;
    /** Height of letters. */
    size: number;
    color: string;
  }

  const lineHeight = 1.25;
  const id = $props.id();
  let file = $state.raw<File>();
  let password: string | undefined;
  let document = $state.raw<PDFDocumentProxy>();
  let page = $state(0);
  let ratio = $state(1.4);
  let fields = $state<FormField[]>([]);
  let filled = false;
  let items = $state<Item[]>([]);
  let selected = $state<number>();
  let holder = $state<HTMLDivElement>();
  let sheet = $state<HTMLDivElement>();
  let error = $state('');
  let saved = $state('');
  let busy = $state(false);
  let dialog: PasswordDialog;
  let signature: SignatureDialog;
  let pictureInput: HTMLInputElement;
  let drag: { item: Item; startX: number; startY: number; from: Item; resize: boolean } | undefined;
  let next = 0;

  const current = $derived(items.find((item) => item.id === selected));

  onMount(() => close);

  function close() {
    void document?.loadingTask.destroy();
    for (const { picture } of items) if (picture) URL.revokeObjectURL(picture.url);
    [document, file, items, fields, selected, filled] = [undefined, undefined, [], [], undefined, false];
  }

  async function open([chosen]: File[]) {
    if (!chosen) return;
    error = saved = '';
    let entered: string | undefined;
    for (;;) {
      try {
        const opened = await openPdf(chosen, entered);
        close();
        [file, password, page, document] = [chosen, entered, 0, opened];
        return;
      } catch (reason) {
        if (reason instanceof CodedError && /password/i.test(reason.code)) {
          entered = await dialog.ask(chosen.name, reason.code === 'wrongPassword');
          if (entered !== undefined) continue;
          return;
        }
        error = explain(reason);
        return;
      }
    }
  }

  $effect(() => {
    if (!document || !holder) return;
    const [source, target, index] = [document, holder, page];
    let shown = true;
    const longest = Math.min(2800, Math.max(1100, target.clientWidth * 1.4) * Math.min(2, devicePixelRatio));
    fields = [];
    Promise.all([drawPage(source, index, { longest }), formFields(source, index)]).then(
      ([canvas, found]) => {
        if (!shown) return;
        ratio = canvas.height / canvas.width;
        canvas.role = 'img';
        canvas.ariaLabel = t('preview.pageOf', { page: index + 1, count: source.numPages });
        target.replaceChildren(canvas);
        fields = found;
      },
      (reason) => shown && (error = explain(reason)),
    );
    return () => (shown = false);
  });

  function fill(field: FormField, value: string | boolean) {
    filled = true;
    field.value = value;
    document!.annotationStorage.setValue(field.id, { value });
    if (field.kind !== 'radio') return;
    for (const other of fields) {
      if (other === field || other.kind !== 'radio' || other.group !== field.group) continue;
      other.value = false;
      document!.annotationStorage.setValue(other.id, { value: false });
    }
  }

  function add(item: Pick<Item, 'width' | 'height'> & Partial<Item>) {
    const added = { id: next++, page, x: (1 - item.width) / 2, y: 0.4, size: 0.02, color: '#000000', ...item };
    items.push(added);
    selected = added.id;
    saved = '';
  }

  /** Space that text takes. */
  function fit(item: Item) {
    const context = window.document.createElement('canvas').getContext('2d')!;
    context.font = '100px Helvetica, Arial, sans-serif';
    const lines = item.text!.split('\n');
    item.width = Math.max(0.02, ...lines.map((line) => (context.measureText(line).width / 100) * item.size * ratio));
    item.height = lines.length * item.size * lineHeight;
  }

  function addText(text: string) {
    add({ text, width: 0.1, height: 0.03 });
    fit(current!);
  }

  async function addSignature() {
    const ink = await signature.ask();
    if (!ink) return;
    const width = Math.min(0.35, ((ink.width / ink.height) * 0.12) * ratio);
    add({ ink, color: ink.color, width, height: ((width / ink.width) * ink.height) / ratio });
  }

  async function addPicture(blob?: File) {
    if (!blob) return;
    try {
      const bitmap = await createImageBitmap(blob);
      const width = Math.min(0.4, ((bitmap.width / bitmap.height) * 0.3) * ratio);
      add({ picture: { blob, url: URL.createObjectURL(blob) }, width, height: ((width / bitmap.width) * bitmap.height) / ratio });
      bitmap.close();
    } catch {
      error = t('errors.decode');
    }
  }

  function remove(item: Item) {
    if (item.picture) URL.revokeObjectURL(item.picture.url);
    items = items.filter((other) => other.id !== item.id);
  }

  const within = (value: number, size: number) => Math.min(Math.max(value, 0.03 - size), 0.97);

  function resize(item: Item, width: number) {
    const factor = Math.max(0.02, Math.min(1, width)) / item.width;
    item.width *= factor;
    item.height *= factor;
    item.size *= factor;
  }

  function press(event: PointerEvent, item: Item, resizing: boolean) {
    if (event.button) return;
    event.stopPropagation();
    selected = item.id;
    (event.currentTarget as Element).setPointerCapture(event.pointerId);
    drag = { item, startX: event.clientX, startY: event.clientY, from: $state.snapshot(item) as Item, resize: resizing };
  }

  function move(event: PointerEvent) {
    if (!drag || !sheet) return;
    const box = sheet.getBoundingClientRect();
    const [right, down] = [(event.clientX - drag.startX) / box.width, (event.clientY - drag.startY) / box.height];
    if (drag.resize) resize(drag.item, drag.from.width + right);
    else {
      drag.item.x = within(drag.from.x + right, drag.item.width);
      drag.item.y = within(drag.from.y + down, drag.item.height);
    }
  }

  function key(event: KeyboardEvent, item: Item) {
    const step = event.shiftKey ? 0.02 : 0.004;
    const [x, y] = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key] ?? [0, 0];
    if (x || y) {
      item.x = within(item.x + x!, item.width);
      item.y = within(item.y + y!, item.height);
    } else if (event.key === 'Delete' || event.key === 'Backspace') remove(item);
    else if (event.key === '+' || event.key === '-') resize(item, item.width * (event.key === '+' ? 1.05 : 0.95));
    else return;
    event.preventDefault();
  }

  /** Text as a picture, for letters that the fonts built into every PDF reader do not have. */
  async function picture(item: Item): Promise<Blob> {
    const size = 64;
    const canvas = new OffscreenCanvas(1, 1);
    const height = Math.ceil(size * lineHeight * item.text!.split('\n').length);
    canvas.width = Math.ceil((item.width / item.size / ratio) * size) + 4;
    canvas.height = height;
    const context = canvas.getContext('2d')!;
    context.font = `${size}px Helvetica, Arial, sans-serif`;
    context.fillStyle = item.color;
    context.textBaseline = 'middle';
    item.text!.split('\n').forEach((line, i) => context.fillText(line, 0, size * lineHeight * (i + 0.5)));
    return canvas.convertToBlob();
  }

  async function finish() {
    busy = true;
    error = saved = '';
    try {
      const base = filled ? new Blob([(await document!.saveDocument()) as Uint8Array<ArrayBuffer>]) : file!;
      const stamps: Stamp[] = [];
      for (const item of $state.snapshot(items) as Item[]) {
        const place = { page: item.page, x: item.x, y: item.y, width: item.width, height: item.height };
        if (item.ink) stamps.push({ kind: 'ink', ...place, path: item.ink.path, boxWidth: item.ink.width, thickness: item.ink.thickness, color: item.color });
        else if (item.picture) stamps.push({ kind: 'picture', ...place, picture: item.picture.blob });
        else if (/^[\n\x20-\x7e\xa0-\xff]*$/.test(item.text!)) stamps.push({ kind: 'text', ...place, text: item.text!, size: item.size, lineHeight, color: item.color });
        else if (item.text) stamps.push({ kind: 'picture', ...place, picture: await picture(item) });
      }
      const blob = stamps.length ? await pdfPool.call('stamp', [base, password, stamps]) : base;
      const name = rename(file!.name, 'pdf', ` ${t('pdf.signedName')}`);
      save(blob, name);
      saved = t('archives.created', { name, size: formatBytes(blob.size) });
    } catch (reason) {
      error = explain(reason);
    } finally {
      busy = false;
    }
  }

  const today = () => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date());
</script>

<PasswordDialog bind:this={dialog} />
<SignatureDialog bind:this={signature} />

<div class="tool-grid">
  <div class="tool-main">
    <div class="toolbar">
      <FileDrop onfiles={open} accept={accept('pdf')} multiple={false} label={t('archives.openAnother')} prompt={t('pdf.dropOne')} empty={!document} />
      {#if document}
        <span class="name">{file?.name}</span>
        <button type="button" class="end primary" disabled={busy} onclick={finish}><Icon name="disk" />{t('files.save')}</button>
      {/if}
    </div>
    {#if error}<div class="note" role="alert"><Icon name="exclamation" /><span>{error}</span></div>{/if}
    {#if saved}<p role="status">{saved}</p>{/if}
    {#if document}
      <section class="sunken desk" aria-label={t('preview.title')}>
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div class="sheet" bind:this={sheet} style:--ratio={1 / ratio} onpointerdown={(event) => { if (event.target === event.currentTarget || (event.target as Element).nodeName === 'CANVAS') selected = undefined; }} onpointermove={move} onpointerup={() => (drag = undefined)} onpointercancel={() => (drag = undefined)}>
          <div bind:this={holder} class="page"></div>
          {#each fields as field (field.id)}
            {const place = `left:${field.left}%;top:${field.top}%;width:${field.width}%;height:${field.height}%;--room:${field.multiline ? 2.4 : field.height * ratio * 0.62}cqi`}
            {#if field.kind === 'check' || field.kind === 'radio'}
              <input class="field-input" type={field.kind === 'check' ? 'checkbox' : 'radio'} name={`${id}-${field.group}`} style={place} aria-label={field.label} checked={!!field.value} onchange={(event) => fill(field, event.currentTarget.checked)} />
            {:else if field.kind === 'choice'}
              <select class="field-input" style={place} aria-label={field.label} value={field.value} onchange={(event) => fill(field, event.currentTarget.value)}>
                {#each field.options as option (option.value)}<option value={option.value}>{option.label}</option>{/each}
              </select>
            {:else if field.multiline}
              <textarea class="field-input" style={place} aria-label={field.label} maxlength={field.longest} value={String(field.value)} oninput={(event) => fill(field, event.currentTarget.value)}></textarea>
            {:else}
              <input class="field-input" type={field.password ? 'password' : 'text'} autocomplete="off" style={place} aria-label={field.label} maxlength={field.longest} value={field.value} oninput={(event) => fill(field, event.currentTarget.value)} />
            {/if}
          {/each}
          {#each items as item (item.id)}
            {#if item.page === page}
              <div
                class={['item', { selected: item.id === selected }]}
                role="button"
                tabindex="0"
                aria-label={item.ink ? t('pdf.signature') : item.picture ? t('pdf.picture') : t('pdf.textItem', { text: item.text ?? '' })}
                style:left="{item.x * 100}%"
                style:top="{item.y * 100}%"
                style:width="{item.width * 100}%"
                style:height="{item.height * 100}%"
                onpointerdown={(event) => press(event, item, false)}
                onfocus={() => (selected = item.id)}
                onkeydown={(event) => key(event, item)}
              >
                {#if item.ink}
                  <svg viewBox="0 0 {item.ink.width} {item.ink.height}" preserveAspectRatio="none"><path d={item.ink.path} fill="none" stroke={item.color} stroke-width={item.ink.thickness} stroke-linecap="round" /></svg>
                {:else if item.picture}
                  <img src={item.picture.url} alt="" draggable="false" />
                {:else}
                  <span class="text" style:font-size="calc({item.size} * {ratio} * 100cqi)" style:line-height={lineHeight} style:color={item.color}>{item.text}</span>
                {/if}
                {#if item.id === selected}<span class="handle" aria-hidden="true" onpointerdown={(event) => press(event, item, true)}></span>{/if}
              </div>
            {/if}
          {/each}
        </div>
      </section>
      {#if document.numPages > 1}
        <div class="toolbar pager">
          <button type="button" class="icon-button" disabled={!page} aria-label={t('preview.previous')} onclick={() => page--}><Icon name="arrow_left" /></button>
          <span role="status">{t('preview.pageOf', { page: page + 1, count: document.numPages })}</span>
          <button type="button" class="icon-button" disabled={page === document.numPages - 1} aria-label={t('preview.next')} onclick={() => page++}><Icon name="arrow_right" /></button>
        </div>
      {/if}
    {/if}
  </div>
  <div class="tool-options">
    <fieldset disabled={!document}>
      <legend>{t('pdf.addToPage')}</legend>
      <div class="fields">
        <button type="button" onclick={addSignature}>{t('pdf.addSignature')}</button>
        <button type="button" onclick={() => addText(t('pdf.newText'))}>{t('pdf.addText')}</button>
        <button type="button" onclick={() => addText(today())}>{t('pdf.addDate')}</button>
        <button type="button" onclick={() => pictureInput.click()}>{t('pdf.addPicture')}</button>
        <p class="hint">{t(fields.length ? 'pdf.formHint' : 'pdf.signHint')}</p>
      </div>
    </fieldset>
    {#if current}
      <fieldset>
        <legend>{t('pdf.selectedItem')}</legend>
        <div class="fields">
          {#if current.text !== undefined}
            <div class="field">
              <label for="{id}-item">{t('pdf.text')}</label>
              <textarea id="{id}-item" rows="3" bind:value={() => current.text!, (text) => { current.text = text; fit(current); }}></textarea>
            </div>
          {/if}
          {#if !current.picture}<label class="with-unit">{t('pdf.color')} <input type="color" bind:value={current.color} /></label>{/if}
          <button type="button" onclick={() => remove(current)}><Icon name="delete" />{t('pdf.delete')}</button>
        </div>
      </fieldset>
    {/if}
  </div>
</div>
<input bind:this={pictureInput} type="file" hidden accept="image/png,image/jpeg,image/webp" onchange={() => { void addPicture(pictureInput.files![0]); pictureInput.value = ''; }} />

<style>
  .toolbar :global(.zone) {
    flex: 1;
  }

  .name {
    overflow: hidden;
    flex: 0 1 auto;
    min-inline-size: 0;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .desk {
    display: grid;
    justify-items: center;
    min-inline-size: 0;
    padding: .75rem;
    background: var(--line);
  }

  .sheet {
    position: relative;
    inline-size: min(100%, calc(var(--view) * 1.35 * var(--ratio)));
    background: white;
    aspect-ratio: var(--ratio);
    container-type: inline-size;
    direction: ltr;
  }

  .page :global(canvas) {
    display: block;
    inline-size: 100%;
    block-size: auto;
  }

  .field-input {
    position: absolute;
    min-block-size: 0;
    padding: 0 .15rem;
    background-color: #dceaff;
    box-shadow: inset 0 0 0 1px #6f8fc0;
    font-size: max(8px, min(var(--room), 2.4cqi));
    resize: none;
  }

  select.field-input {
    padding-inline-end: 0;
    background-image: none;
  }

  .field-input:is([type='checkbox'], [type='radio']) {
    padding: 0;
    background-size: 70%;
  }

  .item {
    position: absolute;
    cursor: move;
    touch-action: none;
    user-select: none;
  }

  .item:hover,
  .item.selected {
    outline: 1px dashed var(--navy);
    outline-offset: 2px;
  }

  .item > svg,
  .item > img {
    display: block;
    inline-size: 100%;
    block-size: 100%;
    overflow: visible;
  }

  .text {
    display: block;
    font-family: Helvetica, Arial, sans-serif;
    white-space: pre;
  }

  .handle {
    position: absolute;
    inset-block-end: -9px;
    inset-inline-end: -9px;
    inline-size: 14px;
    block-size: 14px;
    background: var(--silver);
    box-shadow: var(--raised);
    cursor: nwse-resize;
    touch-action: none;
  }

  @media (pointer: coarse) {
    .handle {
      inset-block-end: -20px;
      inset-inline-end: -20px;
      inline-size: 28px;
      block-size: 28px;
    }
  }

  .pager {
    justify-content: center;
  }
</style>
