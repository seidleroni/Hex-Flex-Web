<script lang="ts">
  import { app } from '../state.svelte';
  import { sampleHex, sampleName } from '../sample';
  import Icon from './Icon.svelte';
  import AppFooter from './AppFooter.svelte';

  interface Props {
    onOpen: () => void;
  }
  let { onOpen }: Props = $props();

  const cols = Array.from({ length: 16 }, (_, i) => i.toString(16).toUpperCase().padStart(2, '0'));

  async function sampleView() {
    await app.load('view', sampleHex(1));
  }
  async function sampleCompare() {
    app.mode = 'compare';
    await Promise.all([app.load('a', sampleHex(1)), app.load('b', sampleHex(2))]);
  }

  const formats: Array<[string, string, string]> = [
    ['Intel HEX', '.hex .ihex .ihx .h86', '00 data · 01 EOF · 02/04 extended segment/linear address · 03/05 start address'],
    ['', '', '0A–0E micro:bit Universal Hex (board selectable)'],
    ['S-record', '.srec .s19 .s28 .s37 .mot', 'S0 header · S1/S2/S3 data · S5/S6 count · S7/S8/S9 start'],
  ];
  const keys: Array<[string, string]> = [
    ['Ctrl O', 'open file(s)'],
    ['Ctrl V', 'paste HEX / S-record text'],
    ['Ctrl G', 'go to address'],
    ['Ctrl F', 'find bytes or text'],
    ['Ctrl K', 'command palette'],
    ['N / Shift N', 'next / previous change (Compare)'],
    ['?', 'all shortcuts'],
  ];
</script>

<section class="start">
  <div class="pane" aria-label="No file loaded">
    <div class="pane-h mono" aria-hidden="true">
      <span class="addr">ADDRESS</span>
      <span class="cols">{#each cols as c, i (c)}<span class:g8={i === 8}>{c}</span>{/each}</span>
      <span class="asc">ASCII</span>
    </div>
    <div class="pane-b">
      <div class="msg">
        <h1 class="mono">no file loaded</h1>
        <p>Drop a HEX or S-record file anywhere in this window, or open one.</p>
        <div class="actions">
          <button class="btn primary" onclick={onOpen}><Icon name="open" size={15} /> Open file… <span class="kbd">Ctrl O</span></button>
          <button class="btn" onclick={() => app.switchMode('compare')}><Icon name="compare" size={15} /> Compare two files…</button>
        </div>
        <p class="dim">Two files dropped or picked together open in Compare; the older one becomes A.</p>

        <div class="samples">
          <div class="k">Samples <span class="dim">— synthetic STM32-style images, generated locally</span></div>
          <button class="sample mono" onclick={sampleView}>{sampleName(1)}</button>
          <button class="sample mono" onclick={sampleCompare}>{sampleName(1)} ↔ {sampleName(2)}</button>
        </div>
      </div>
    </div>
  </div>

  <aside class="ref">
    <h2>Formats</h2>
    <table>
      <tbody>
        {#each formats as [name, ext, recs], i (i)}
          <tr><th>{name}</th><td><span class="mono ext">{ext}</span>{#if ext}<br />{/if}<span class="dim">{recs}</span></td></tr>
        {/each}
      </tbody>
    </table>

    <h2>Keys</h2>
    <table class="keys">
      <tbody>
        {#each keys as [k, d] (k)}<tr><th><span class="kbd">{k}</span></th><td>{d}</td></tr>{/each}
      </tbody>
    </table>

    <h2>Notes</h2>
    <ul>
      <li>Files are parsed in a Web Worker in this tab. Nothing is uploaded; after the first visit it works offline.</li>
      <li>Strict by default: the first bad record stops with its line and column. Lenient mode is offered on error.</li>
      <li>Compare groups changes into regions and labels moved code and re-link fix-ups (Cortex-M) so real edits stand out.</li>
    </ul>
  </aside>

  <div class="footer"><AppFooter /></div>
</section>

<style>
  .start {
    flex: 1;
    min-height: 0;
    overflow: auto;
    display: grid;
    grid-template-columns: minmax(0, 1fr) 360px;
    grid-template-rows: minmax(0, 1fr) auto;
    gap: 14px;
    padding: 14px;
  }
  .pane {
    display: flex;
    flex-direction: column;
    min-height: 320px;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--bg-grid);
    overflow: hidden;
  }
  /* Same header as the hex grid, so the empty page reads as the tool, not a splash screen. */
  .pane-h {
    display: flex;
    align-items: center;
    height: 26px;
    padding: 0 12px;
    border-bottom: 1px solid var(--line);
    background: var(--panel);
    font-size: 11px;
    color: var(--text-faint);
    white-space: nowrap;
    overflow: hidden;
  }
  .addr {
    width: var(--addr-w);
    flex: none;
  }
  .cols {
    display: flex;
    flex: none;
  }
  .cols span {
    width: var(--cell-w);
    text-align: center;
  }
  .cols .g8 {
    margin-left: 8px;
  }
  .asc {
    margin-left: 20px;
  }
  .pane-b {
    flex: 1 0 auto;
    padding: 28px 24px;
    background: repeating-linear-gradient(180deg, transparent 0 calc(var(--row-h) - 1px), color-mix(in srgb, var(--line) 35%, transparent) calc(var(--row-h) - 1px) var(--row-h));
  }
  .msg {
    max-width: 620px;
    padding: 18px 20px;
    border: 1px dashed var(--line-strong);
    border-radius: var(--radius);
    background: var(--bg-grid);
  }
  h1 {
    margin: 0 0 10px;
    font-size: 13px;
    font-weight: 600;
    color: var(--text-dim);
  }
  p {
    margin: 0 0 12px;
    line-height: 1.5;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin: 0 0 12px;
  }
  .actions .kbd {
    margin-left: 4px;
    background: transparent;
    border-color: color-mix(in srgb, var(--accent-ink) 35%, transparent);
    color: inherit;
  }
  .dim {
    color: var(--text-faint);
  }
  .samples {
    margin-top: 18px;
    padding-top: 12px;
    border-top: 1px solid var(--line);
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
  }
  .k {
    font-size: 12px;
    font-weight: 600;
    margin-bottom: 2px;
  }
  .k .dim {
    font-weight: 400;
  }
  .sample {
    padding: 2px 0;
    border: none;
    background: none;
    color: var(--accent);
    font-size: 12.5px;
    text-align: left;
    cursor: pointer;
  }
  .sample:hover {
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  .ref {
    min-width: 0;
    padding: 4px 4px 0;
    font-size: 12.5px;
  }
  h2 {
    margin: 0 0 6px;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--text-faint);
  }
  h2:not(:first-child) {
    margin-top: 20px;
  }
  table {
    width: 100%;
    border-collapse: collapse;
  }
  th,
  td {
    padding: 4px 0;
    vertical-align: top;
    text-align: left;
    border-bottom: 1px solid var(--line);
  }
  th {
    width: 92px;
    padding-right: 10px;
    font-weight: 600;
    white-space: nowrap;
  }
  .keys th {
    width: 110px;
    font-weight: 400;
  }
  .ext {
    font-size: 11.5px;
  }
  td .dim {
    font-size: 12px;
  }
  ul {
    margin: 0;
    padding-left: 16px;
    color: var(--text-dim);
    line-height: 1.5;
  }
  li + li {
    margin-top: 4px;
  }
  .footer {
    grid-column: 1 / -1;
  }
  @media (max-width: 900px) {
    .start {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: auto;
    }
    .pane {
      /* Single column: rows size to content (the page scrolls), so never clip the pane. */
      min-height: auto;
      overflow: visible;
    }
  }
  @media (max-width: 560px) {
    .start {
      padding: 10px;
    }
    .pane-h .cols,
    .pane-h .asc {
      display: none;
    }
    .pane-b {
      padding: 14px 10px;
    }
    .msg {
      padding: 14px;
    }
  }
</style>
