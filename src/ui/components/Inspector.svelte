<script lang="ts">
  import type { Doc } from '../doc';
  import type { Selection } from '../grid/engine';
  import { inspectAt } from '../../core/inspect';
  import { addr, hex, int, size } from '../../core/format';
  import { CRC_SPECS, Crc, SUM_SPECS } from '../../core/checksum';
  import { COPY_FORMATS, copyText, selectionBytes, type CopyFormat, type ExportFormat } from '../clip';
  import { app } from '../state.svelte';
  import Icon from './Icon.svelte';

  interface Props {
    doc: Doc;
    cursor: number;
    sel: Selection | null;
    onCopy: (f: CopyFormat) => void;
    onExport: (f: ExportFormat) => void;
    onGoto: (a: number) => void;
  }
  let { doc, cursor, sel, onCopy, onExport, onGoto }: Props = $props();

  let littleEndian = $state(true);
  let showAllSums = $state(false);

  const rows = $derived(cursor >= 0 ? inspectAt(doc.image, cursor) : []);
  const range = $derived(sel ? { lo: Math.min(sel.anchor, sel.head), hi: Math.max(sel.anchor, sel.head) } : null);
  const block = $derived(cursor >= 0 ? doc.blocks.find((b) => cursor >= b.start && cursor < b.end) : undefined);

  const CHECKSUM_LIMIT = 64 * 1024 * 1024;
  const sums = $derived.by(() => {
    if (!range || range.hi - range.lo + 1 > CHECKSUM_LIMIT) return null;
    const { bytes, undefinedCount } = selectionBytes(doc.image, range.lo, range.hi);
    const crcs = CRC_SPECS.map((s) => ({ id: s.id, name: s.name, width: s.width, value: new Crc(s).update(bytes).digest(), note: s.note }));
    const simple = SUM_SPECS.map((s) => ({ id: s.id, name: s.name, width: s.width, value: s.compute(bytes), note: undefined }));
    return { list: [...crcs, ...simple], undefinedCount };
  });
  const PRIMARY = new Set(['crc32', 'crc32-stm32', 'crc16-ccitt-false', 'sum8']);

  async function copyValue(v: string) {
    if (await copyText(v)) app.toast('ok', `Copied ${v}`, undefined, 1800);
  }
</script>

<div class="insp">
  <section>
    <div class="head">
      <span class="section-title">Cursor</span>
      <div class="seg mini" role="group" aria-label="Byte order">
        <button aria-pressed={littleEndian} onclick={() => (littleEndian = true)} title="Little-endian">LE</button>
        <button aria-pressed={!littleEndian} onclick={() => (littleEndian = false)} title="Big-endian">BE</button>
      </div>
    </div>
    {#if cursor >= 0}
      <div class="cur">
        <button class="addr mono" onclick={() => copyValue(addr(cursor))} title="Copy address">{addr(cursor)}</button>
        {#if block}
          <span class="dim">block {doc.blocks.indexOf(block) + 1} + 0x{hex(cursor - block.start, 1)}</span>
        {:else}
          <span class="dim">not in a block</span>
        {/if}
      </div>
      <table class="vals mono">
        <tbody>
          {#each rows as r (r.label)}
            {@const v = littleEndian ? r.le : r.be}
            <tr class:na={v === null}>
              <th>{r.label}</th>
              <td>
                {#if v !== null}<button class="val" onclick={() => copyValue(v.split('  ')[0])} title="Copy">{v}</button>{:else}<span class="dim">—</span>{/if}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
      {#if rows.length && rows[0].le === null}<p class="dim small">Undefined byte — not present in the file.</p>{/if}
    {:else}
      <p class="dim small">Click a byte or use the arrow keys.</p>
    {/if}
  </section>

  <section>
    <div class="head"><span class="section-title">Selection</span></div>
    {#if range}
      <div class="selinfo">
        <button class="lnk mono" onclick={() => onGoto(range.lo)}>{addr(range.lo)}</button> – <button class="lnk mono" onclick={() => onGoto(range.hi)}>{addr(range.hi)}</button>
        <div class="dim">{int(range.hi - range.lo + 1)} bytes ({size(range.hi - range.lo + 1)}){sums?.undefinedCount ? ` · ${int(sums.undefinedCount)} undefined (counted as FF)` : ''}</div>
      </div>
      {#if sums}
        <div class="sums">
          {#each sums.list.filter((s) => showAllSums || PRIMARY.has(s.id)) as s (s.id)}
            <button class="sum" data-testid="sum-{s.id}" onclick={() => copyValue(hex(s.value, s.width / 4))} title={s.note ?? `${s.name} — click to copy`}>
              <span class="k">{s.name}</span>
              <span class="v mono">{hex(s.value, s.width / 4)}</span>
            </button>
          {/each}
          <button class="more" onclick={() => (showAllSums = !showAllSums)}>{showAllSums ? 'Fewer checksums' : `All ${sums.list.length} checksums`}</button>
        </div>
      {:else}
        <p class="dim small">Selection too large for live checksums (&gt; 64 MiB).</p>
      {/if}
    {:else}
      <p class="dim small">Shift+click, drag or Shift+arrows to select. Double-click a block in the sidebar to select it.</p>
    {/if}
  </section>

  <section>
    <div class="head"><span class="section-title">Copy {range ? 'selection' : 'byte'} as</span></div>
    <div class="btns">
      {#each COPY_FORMATS as f (f.id)}
        <button class="btn sm mono" disabled={cursor < 0} onclick={() => onCopy(f.id)} title={f.title}>{f.label}</button>
      {/each}
    </div>
  </section>

  <section>
    <div class="head"><span class="section-title">Export {range ? 'selection' : 'current block'}</span></div>
    <div class="btns">
      <button class="btn sm" onclick={() => onExport('bin')} title="Raw binary; holes filled with 0xFF"><Icon name="download" size={13} /> .bin</button>
      <button class="btn sm" onclick={() => onExport('ihex')}><Icon name="download" size={13} /> .hex</button>
      <button class="btn sm" onclick={() => onExport('srec')}><Icon name="download" size={13} /> .srec</button>
    </div>
  </section>
</div>

<style>
  .insp {
    padding: 4px 14px 24px;
    font-size: 12.5px;
  }
  section {
    padding: 12px 0;
    border-bottom: 1px solid var(--line);
  }
  section:last-child {
    border-bottom: none;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 8px;
  }
  .seg.mini button {
    height: 20px;
    padding: 0 7px;
    font-size: 11px;
  }
  .cur {
    display: flex;
    align-items: baseline;
    gap: 10px;
    margin-bottom: 6px;
  }
  .addr {
    border: none;
    background: none;
    padding: 0;
    font-size: 16px;
    font-weight: 650;
    color: var(--accent);
  }
  .dim {
    color: var(--text-faint);
  }
  .small {
    font-size: 12px;
    margin: 4px 0;
    line-height: 1.55;
  }
  .vals {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
  }
  .vals th {
    width: 56px;
    text-align: left;
    font-weight: 500;
    color: var(--text-faint);
    padding: 2px 0;
  }
  .vals td {
    padding: 2px 0;
    text-align: right;
  }
  .vals tr:hover td,
  .vals tr:hover th {
    background: var(--panel-2);
  }
  .val {
    border: none;
    background: none;
    padding: 0;
    font: inherit;
    color: var(--text);
    text-align: right;
  }
  .val:hover {
    color: var(--accent);
  }
  .selinfo {
    line-height: 1.6;
  }
  .lnk {
    border: none;
    background: none;
    padding: 0;
    color: var(--accent);
  }
  .sums {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-top: 10px;
  }
  .sum {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    padding: 5px 8px;
    border-radius: 6px;
    border: 1px solid var(--line);
    background: var(--panel-2);
    text-align: left;
    font-size: 11.5px;
    color: var(--text-dim);
  }
  .sum:hover {
    border-color: var(--line-strong);
  }
  .sum .v {
    color: var(--text);
  }
  .more {
    align-self: flex-start;
    border: none;
    background: none;
    padding: 2px 0;
    color: var(--accent);
    font-size: 11.5px;
  }
  .btns {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 5px;
  }
  .btns :global(.btn) {
    justify-content: center;
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
