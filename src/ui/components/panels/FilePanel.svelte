<script lang="ts">
  import type { Doc } from '../../doc';
  import { addr, hex, int, percent, size } from '../../../core/format';
  import { copyText } from '../../clip';
  import { app, type Slot } from '../../state.svelte';
  import { universalBoardName } from '../../../core/universal';
  import Icon from '../Icon.svelte';

  interface Props {
    doc: Doc;
    onGoto: (a: number) => void;
    /** Slot the document is open in (for re-opening with another Universal Hex board). */
    slot?: Slot;
  }
  let { doc, onGoto, slot = 'view' }: Props = $props();

  const img = $derived(doc.image);
  const sha = $derived(app.hashes[doc.id] ?? doc.fileSha256);
  const span = $derived(img.end - img.start);
  const startText = $derived(
    !doc.start ? null : doc.start.kind === 'linear' ? addr(doc.start.address) : `${hex(doc.start.cs, 4)}:${hex(doc.start.ip, 4)}`,
  );
  const startAddr = $derived(!doc.start ? -1 : doc.start.kind === 'linear' ? doc.start.address : doc.start.cs * 16 + doc.start.ip);

  // Histogram bars (log-scaled) for a quick content fingerprint.
  const bars = $derived.by(() => {
    const h = doc.stats.histogram;
    let max = 1;
    for (let i = 0; i < 256; i++) if (h[i] > max) max = h[i];
    const lm = Math.log1p(max);
    return Array.from(h, (c) => Math.log1p(c) / lm);
  });

  async function copy(text: string, what: string) {
    if (await copyText(text)) app.toast('ok', `${what} copied`, undefined, 2000);
  }
  const recSizes = $derived(
    doc.records.minDataLength === doc.records.maxDataLength ? `${doc.records.maxDataLength}` : `${doc.records.minDataLength}–${doc.records.maxDataLength}`,
  );
</script>

<div class="panel">
  <dl class="facts">
    <dt>Format</dt>
    <dd>
      {doc.format === 'ihex' ? 'Intel HEX' : 'Motorola S-record'}{doc.header ? ` · “${doc.header}”` : ''}
      {#if doc.concatenated}<span class="chip">{doc.concatenated + 1} concatenated images</span>{/if}
      {#if doc.universal}<span class="chip">micro:bit Universal Hex</span>{/if}
    </dd>
    {#if doc.universal}
      <dt>Images</dt>
      <dd>
        <div class="boards" role="radiogroup" aria-label="Universal Hex image">
          {#each doc.universal.boards as b (b.id)}
            <button
              class="board"
              role="radio"
              aria-checked={b.id === doc.universal.board}
              data-testid="uh-board"
              data-board={b.id}
              onclick={() => b.id !== doc.universal?.board && app.selectBoard(slot, b.id)}
              title="Show the image for board ID 0x{hex(b.id, 4)}"
            >
              <span class="bn">{universalBoardName(b.id)}</span>
              <span class="mono dim">0x{hex(b.id, 4)} · {size(b.bytes)}</span>
            </button>
          {/each}
        </div>
      </dd>
    {/if}
    <dt>File</dt>
    <dd>{size(doc.fileSize)} · {int(doc.lines)} lines · {doc.lineEnding}</dd>
    <dt>Records</dt>
    <dd>
      {int(doc.records.total)} total · {int(doc.records.data)} data records of {recSizes} B
      <div class="types">
        {#each Object.entries(doc.records.byType).sort() as [t, n] (t)}<span class="chip mono">{t}: {int(n)}</span>{/each}
      </div>
    </dd>
    <dt>Range</dt>
    <dd class="mono" data-testid="fact-range" data-start={img.start} data-end={img.end}>
      {#if img.isEmpty}—{:else}<button class="lnk" onclick={() => onGoto(img.start)}>{addr(img.start)}</button> – <button class="lnk" onclick={() => onGoto(img.end - 1)}>{addr(img.end - 1)}</button>{/if}
    </dd>
    <dt>Data</dt>
    <dd data-testid="fact-data" data-bytes={img.size}><b>{size(img.size)}</b> <span class="dim">({int(img.size)} bytes)</span></dd>
    <dt>Span</dt>
    <dd>{size(span)} · {percent(img.size, span)} defined</dd>
    <dt>Layout</dt>
    <dd data-testid="fact-layout" data-blocks={doc.blocks.length} data-runs={doc.runCount}>{doc.blocks.length} block{doc.blocks.length === 1 ? '' : 's'} · {int(doc.runCount)} contiguous run{doc.runCount === 1 ? '' : 's'}</dd>
    <dt>Start</dt>
    <dd class="mono" data-testid="fact-start">
      {#if startText}<button class="lnk" onclick={() => onGoto(startAddr)} title="Execution start address record">{startText}</button>{:else}<span class="dim">none</span>{/if}
    </dd>
    <dt>Content</dt>
    <dd>
      {percent(doc.stats.ff, img.size)} 0xFF · {percent(doc.stats.zero, img.size)} 0x00 · {percent(doc.stats.printable, img.size)} printable
      <div class="dim">entropy {doc.stats.entropy.toFixed(2)} bits/byte</div>
    </dd>
  </dl>

  <div class="section-title">Fingerprints</div>
  <div class="hashes">
    <button class="hash" onclick={() => copy(hex(doc.imageCrc32), 'CRC-32')} title="CRC-32 of all defined bytes in address order. Click to copy.">
      <span class="k">CRC-32 image</span><span class="v mono" data-testid="crc32">{hex(doc.imageCrc32)}</span><Icon name="copy" size={13} />
    </button>
    {#if sha}
      <button class="hash" onclick={() => copy(sha, 'SHA-256')} title="SHA-256 of the file as stored on disk. Click to copy.">
        <span class="k">SHA-256 file</span><span class="v mono" data-testid="sha256">{sha.slice(0, 16)}…{sha.slice(-8)}</span><Icon name="copy" size={13} />
      </button>
    {/if}
  </div>

  <div class="section-title">Byte histogram</div>
  <div class="hist" title="Byte value frequency (log scale), 0x00 → 0xFF">
    {#each bars as v, i (i)}
      <span style="height:{Math.max(2, v * 100)}%" class:z={i === 0} class:f={i === 255} class:p={i >= 0x20 && i < 0x7f}></span>
    {/each}
  </div>
  <div class="hist-axis mono"><span>00</span><span>20</span><span>7F</span><span>FF</span></div>

  <div class="foot dim">Parsed in {doc.parseMs.toFixed(1)} ms · loaded in {doc.loadMs.toFixed(0)} ms{doc.lenient ? ' · lenient mode' : ''}</div>
</div>

<style>
  .boards {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .board {
    display: flex;
    flex-direction: column;
    gap: 1px;
    padding: 4px 8px;
    font: inherit;
    font-size: 12px;
    text-align: left;
    color: var(--text-dim);
    background: var(--panel-2);
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    cursor: pointer;
  }
  .board .bn {
    font-weight: 600;
  }
  .board .mono {
    font-size: 11px;
  }
  .board:hover {
    border-color: var(--line-strong);
  }
  .board[aria-checked='true'] {
    color: var(--text);
    background: var(--accent-soft);
    border-color: var(--accent);
    cursor: default;
  }
  .panel {
    padding: 12px 14px 20px;
    font-size: 13px;
  }
  .facts {
    display: grid;
    grid-template-columns: 76px 1fr;
    gap: 7px 10px;
    margin: 0 0 18px;
  }
  dt {
    color: var(--text-faint);
    font-size: 12px;
    padding-top: 1px;
  }
  dd {
    margin: 0;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .dim {
    color: var(--text-faint);
  }
  .types {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-top: 4px;
  }
  .lnk {
    border: none;
    background: none;
    padding: 0;
    color: var(--accent);
    font: inherit;
  }
  .lnk:hover {
    text-decoration: underline;
  }
  .section-title {
    margin: 16px 0 8px;
  }
  .hashes {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .hash {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 7px 9px;
    border-radius: 7px;
    border: 1px solid var(--line);
    background: var(--panel-2);
    text-align: left;
    color: var(--text-faint);
  }
  .hash:hover {
    border-color: var(--line-strong);
    color: var(--text-dim);
  }
  .hash .k {
    font-size: 11.5px;
    width: 84px;
    flex: none;
  }
  .hash .v {
    flex: 1;
    color: var(--text);
    font-size: 12px;
  }
  .hist {
    display: flex;
    align-items: flex-end;
    height: 56px;
    gap: 0;
    padding: 4px;
    border-radius: 7px;
    background: var(--bg-grid);
    border: 1px solid var(--line);
  }
  .hist span {
    flex: 1;
    background: var(--accent);
    opacity: 0.75;
  }
  .hist span.p {
    background: var(--b-ascii);
  }
  .hist span.z,
  .hist span.f {
    background: var(--text-faint);
  }
  .hist-axis {
    display: flex;
    justify-content: space-between;
    font-size: 10px;
    color: var(--text-faint);
    padding: 2px 4px 0;
  }
  .foot {
    margin-top: 18px;
    font-size: 11.5px;
  }
</style>
