<script lang="ts">
  import { t } from '../lib/i18n';
  import type { Ink } from '../lib/pdf-form';

  type Point = [number, number];

  const id = $props.id();
  let dialog: HTMLDialogElement;
  let board = $state<SVGSVGElement>();
  let lines = $state<Point[][]>([]);
  let color = $state('#000080');
  let answer: ((ink?: Ink) => void) | undefined;
  const thickness = 3;

  /** Asks for a drawing. Gives nothing when the visitor changes their mind. */
  export function ask(): Promise<Ink | undefined> {
    lines = [];
    dialog.showModal();
    return new Promise((resolve) => (answer = resolve));
  }

  function close(ink?: Ink) {
    dialog.close();
    answer?.(ink);
    answer = undefined;
  }

  const place = (event: PointerEvent): Point => {
    const box = board!.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top];
  };

  function down(event: PointerEvent) {
    if (event.button) return;
    event.preventDefault();
    board!.setPointerCapture(event.pointerId);
    lines.push([place(event)]);
  }

  function move(event: PointerEvent) {
    if (!board!.hasPointerCapture(event.pointerId)) return;
    const line = lines.at(-1)!;
    for (const step of event.getCoalescedEvents?.() ?? [event]) {
      const point = place(step);
      const last = line.at(-1)!;
      if (Math.hypot(point[0] - last[0], point[1] - last[1]) > 1.5) line.push(point);
    }
  }

  /** Curves through the middle of each step, so corners of the hand's path do not show. */
  function draw(line: Point[], left = 0, top = 0): string {
    const n = (value: number) => value.toFixed(1);
    const at = (i: number) => [line[i]![0] - left, line[i]![1] - top] as const;
    const [x, y] = at(0);
    if (line.length < 3) {
      const [toX, toY] = at(line.length - 1);
      return `M${n(x)} ${n(y)}L${n(toX + 0.1)} ${n(toY)}`;
    }
    let path = `M${n(x)} ${n(y)}`;
    for (let i = 1; i < line.length - 1; i++) {
      const [[ax, ay], [bx, by]] = [at(i), at(i + 1)];
      path += `Q${n(ax)} ${n(ay)} ${n((ax + bx) / 2)} ${n((ay + by) / 2)}`;
    }
    const [endX, endY] = at(line.length - 1);
    return `${path}L${n(endX)} ${n(endY)}`;
  }

  function use() {
    const [xs, ys] = [lines.flat().map(([x]) => x), lines.flat().map(([, y]) => y)];
    const [left, top] = [Math.min(...xs) - thickness, Math.min(...ys) - thickness];
    close({
      path: lines.map((line) => draw(line, left, top)).join(''),
      width: Math.max(...xs) - left + thickness,
      height: Math.max(...ys) - top + thickness,
      thickness,
      color,
    });
  }
</script>

<dialog bind:this={dialog} aria-labelledby="{id}-title" oncancel={(event) => { event.preventDefault(); close(); }}>
  <h2 class="panel-title" id="{id}-title">{t('pdf.signature')}</h2>
  <div class="panel-body fields">
    <p class="hint">{t('pdf.signatureHint')}</p>
    <svg bind:this={board} class="sunken" role="img" aria-label={t('pdf.signature')} onpointerdown={down} onpointermove={move}>
      {#each lines as line, i (i)}<path d={draw(line)} fill="none" stroke={color} stroke-width={thickness} stroke-linecap="round" />{/each}
    </svg>
    <div class="toolbar">
      <label class="with-unit">{t('pdf.color')} <input type="color" bind:value={color} /></label>
      <button type="button" disabled={!lines.length} onclick={() => (lines = [])}>{t('text.clear')}</button>
      <div class="end toolbar">
        <button type="button" class="primary" disabled={!lines.length} onclick={use}>{t('pdf.signatureUse')}</button>
        <button type="button" onclick={() => close()}>{t('pdf.cancel')}</button>
      </div>
    </div>
  </div>
</dialog>

<style>
  dialog {
    inline-size: min(40rem, calc(100vw - 1rem));
  }

  svg {
    inline-size: 100%;
    block-size: 14rem;
    cursor: crosshair;
    touch-action: none;
  }
</style>
