<script lang="ts">
  import { compareTexts, textOf } from '../lib/texts';
  import { fold, type CompareOptions, type Gap, type Row } from '../lib/compare';
  import { accept } from '../lib/files';
  import { t } from '../lib/i18n';
  import { explain } from '../lib/jobs.svelte';
  import { remember } from '../lib/remember.svelte';
  import Icon from './Icon.svelte';
  import TextInput from './TextInput.svelte';

  /** More rows than this take the browser too long to lay out at once. */
  const page = 2000;
  const id = $props.id();
  let options = $state<CompareOptions>({ ignoreCase: false, ignoreSpaces: false });
  remember('text-compare', () => options, (saved) => Object.assign(options, saved));
  let texts = $state(['', '']);
  let names = $state(['', '']);
  let found = $state.raw<{ rows: (Row | Gap)[]; added: number; removed: number }>();
  let open = $state<number[]>([]);
  let limit = $state(page);
  let error = $state('');

  async function read(file: File, side: number) {
    error = '';
    try {
      texts[side] = await textOf(file);
      names[side] = file.name;
    } catch (reason) {
      error = `${file.name}: ${explain(reason)}`;
    }
  }

  $effect(() => {
    const [before, after] = texts as [string, string];
    const settings = $state.snapshot(options);
    if (!before && !after) {
      found = undefined;
      names = ['', ''];
      return;
    }
    if (!before || !after) {
      found = undefined;
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const { rows, added, removed } = await compareTexts(before, after, settings, { signal: controller.signal });
        if (controller.signal.aborted) return;
        found = { rows: fold(rows), added, removed };
        open = [];
        limit = page;
      } catch (reason) {
        if (!controller.signal.aborted) error = explain(reason);
      }
    }, 200);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  });

  const files = accept('text', 'documents', 'pdf', 'subtitles');
</script>

{#snippet line(row: Row)}
  <tr class={row.kind}>
    <td class="number">{row.before}</td>
    <td class="number">{row.after}</td>
    <td class="sign">{#if row.kind !== 'same'}<span aria-hidden="true">{row.kind === 'added' ? '+' : '−'}</span><span class="visually-hidden">{t(`text.${row.kind}`)}</span>{/if}</td>
    <td class="content">{#each row.parts as part, i (i)}{#if part.changed}<mark>{part.text}</mark>{:else}{part.text}{/if}{/each}</td>
  </tr>
{/snippet}

<div class="fields">
  <div class="pair">
    <TextInput label={t('text.before')} bind:value={texts[0]!} accept={files} name={names[0]} placeholder={t('text.comparePlaceholder')} onfile={(file) => read(file, 0)} />
    <TextInput label={t('text.after')} bind:value={texts[1]!} accept={files} name={names[1]} placeholder={t('text.comparePlaceholder')} onfile={(file) => read(file, 1)} />
  </div>
  <div class="toolbar settings">
    <label class="check"><input type="checkbox" bind:checked={options.ignoreCase} /> {t('text.ignoreCase')}</label>
    <label class="check"><input type="checkbox" bind:checked={options.ignoreSpaces} /> {t('text.ignoreSpaces')}</label>
    <button type="button" class="end" disabled={!texts[0] && !texts[1]} onclick={() => { texts.reverse(); names.reverse(); }}>{t('text.swap')}</button>
  </div>
  {#if error}<div class="note" role="alert"><Icon name="exclamation" /><span>{error}</span></div>{/if}
  <section aria-labelledby="{id}-title">
    <h2 id="{id}-title" class="visually-hidden">{t('preview.result')}</h2>
    <p role="status">
      {#if !found}
        {t('text.compareWaiting')}
      {:else if found.added || found.removed}
        {t('text.linesRemoved', { count: found.removed })}, {t('text.linesAdded', { count: found.added })}
      {:else}
        {t('text.identical')}
      {/if}
    </p>
    {#if found && (found.added || found.removed)}
      <div class="list">
        <table>
          <caption class="visually-hidden">{t('text.tabCompare')}</caption>
          <tbody>
            {#each found.rows.slice(0, limit) as row, i (i)}
              {#if row.kind !== 'gap'}
                {@render line(row)}
              {:else if open.includes(i)}
                {#each row.rows as inner (inner.before)}{@render line(inner)}{/each}
              {:else}
                <tr class="gap"><td colspan="4"><button type="button" onclick={() => open.push(i)}>{t('text.gap', { count: row.rows.length })}</button></td></tr>
              {/if}
            {/each}
          </tbody>
        </table>
      </div>
      {#if found.rows.length > limit}<button type="button" onclick={() => (limit += page)}>{t('text.more')}</button>{/if}
    {/if}
  </section>
</div>

<style>
  .fields {
    gap: var(--gap);
  }

  .pair {
    --text-height: calc(var(--view) * .4);
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(22rem, 100%), 1fr));
    gap: var(--gap);
  }

  .settings {
    gap: .375rem 1.25rem;
  }

  section {
    display: grid;
    gap: .4rem;
    min-inline-size: 0;
  }

  .list {
    max-block-size: var(--view);
  }

  td {
    padding: 0 .4rem;
    font: .8125rem/1.45 var(--mono);
    vertical-align: top;
  }

  .number {
    inline-size: 1%;
    color: #555;
    user-select: none;
  }

  .sign {
    inline-size: 1%;
    font-weight: bold;
    user-select: none;
  }

  .content {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    tab-size: 4;
  }

  .removed {
    background: #ffe0e0;
  }

  .added {
    background: #dcf5dc;
  }

  mark {
    background: #ffb3b3;
    color: inherit;
  }

  .added mark {
    background: #9ee29e;
  }

  .gap td {
    padding: .15rem .4rem;
    background: var(--silver);
  }

  .gap button {
    min-block-size: 1.5rem;
  }

  @media (forced-colors: active) {
    mark {
      text-decoration: underline;
    }
  }
</style>
