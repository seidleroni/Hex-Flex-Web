<script lang="ts">
  import { onMount } from 'svelte';
  import type { Doc } from '../doc';
  import { app } from '../state.svelte';
  import { on } from '../bus';
  import { buildLayout } from '../../core/layout';
  import { parseAddress, addr as fmtAddr } from '../../core/format';
  import type { HexGrid, Selection } from '../grid/engine';
  import { copyText, formatBytes, selectionBytes, COPY_LIMIT, exportRange, type CopyFormat, type ExportFormat } from '../clip';
  import { searchInWorker } from '../engine';
  import { readHash, writeHash } from '../deeplink';
  import HexGridView from './HexGrid.svelte';
  import Minimap from './Minimap.svelte';
  import Ribbon from './Ribbon.svelte';
  import Sidebar from './Sidebar.svelte';
  import Inspector from './Inspector.svelte';
  import StatusBar from './StatusBar.svelte';
  import Icon from './Icon.svelte';

  interface Props {
    doc: Doc;
  }
  let { doc }: Props = $props();

  // Narrow screens show 8 bytes per row so a full row fits on a phone.
  let centerW = $state(1200);
  let center: HTMLElement;
  const bytesPerRow = $derived(centerW < 520 ? 8 : 16);
  const layout = $derived(buildLayout([doc.image], bytesPerRow));
  const source = $derived({ layout, images: [doc.image] });
  const columns = [
    { kind: 'hex' as const, side: 0 },
    { kind: 'ascii' as const, side: 0 },
  ];

  let grid: HexGrid | null = $state.raw(null);
  let firstRow = $state(0);
  let visibleRows = $state(0);
  let cursor = $state(-1);
  let sel = $state<Selection | null>(null);
  let hover = $state<number | null>(null);
  let tab = $state<'file' | 'blocks' | 'strings' | 'search' | 'problems'>('file');
  let inspectorOpen = $state(true);
  let sidebarOpen = $state(true);
  /** On narrow screens panels open as drawers over the grid instead of docking. */
  let drawer = $state<'side' | 'insp' | null>(null);
  function toggleSide() {
    if (window.innerWidth <= 900) drawer = drawer === 'side' ? null : 'side';
    else sidebarOpen = !sidebarOpen;
  }
  function toggleInsp() {
    if (window.innerWidth <= 1280) drawer = drawer === 'insp' ? null : 'insp';
    else inspectorOpen = !inspectorOpen;
  }

  // Search state (results are raw typed arrays)
  let hits = $state.raw<Float64Array>(new Float64Array(0));
  let hitLen = $state(0);
  let activeHit = $state(-1);

  const viewStart = $derived(addrAtRow(Math.floor(firstRow)));
  const viewEnd = $derived(addrAtRow(Math.min(layout.totalRows - 1, Math.floor(firstRow + visibleRows))) + layout.bytesPerRow);
  const activeBlock = $derived(blockIndexAt(cursor >= 0 ? cursor : viewStart));

  function addrAtRow(r: number): number {
    // Nearest data row at or after r (gap rows have no address).
    for (let k = r; k < Math.min(layout.totalRows, r + 3); k++) {
      const a = layout.rowAddress(k);
      if (a >= 0) return a;
    }
    const a = layout.rowAddress(Math.max(0, r - 1));
    return a >= 0 ? a : doc.image.start;
  }

  function blockIndexAt(a: number): number {
    const bs = doc.blocks;
    for (let i = 0; i < bs.length; i++) if (a < bs[i].end) return a >= bs[i].start ? i : Math.max(0, i - 1);
    return bs.length - 1;
  }

  const callbacks = {
    onScroll(fr: number, vis: number) {
      firstRow = fr;
      visibleRows = vis;
    },
    onCursor(a: number) {
      cursor = a;
      writeHash({ addr: a, sel });
    },
    onSelection(s: Selection | null) {
      sel = s;
      if (cursor >= 0) writeHash({ addr: cursor, sel: s });
    },
    onHover(a: number | null) {
      hover = a;
    },
    onCopy(fmt: 'hex' | 'text') {
      void copy(fmt === 'hex' ? 'hex' : 'ascii');
    },
    onKey(e: KeyboardEvent) {
      if (e.key === 'F3' || (e.key === 'Enter' && hits.length)) {
        stepHit(e.shiftKey ? -1 : 1);
        e.preventDefault();
        return true;
      }
      return false;
    },
  };

  function goto(a: number, opts: { select?: number; flash?: boolean } = {}) {
    if (!grid) return;
    if (drawer === 'side') drawer = null;
    if (opts.select && opts.select > 1) {
      grid.setSelection({ anchor: a, head: a + opts.select - 1 });
      grid.reveal(a, 'center');
    } else grid.setCursor(a, { reveal: 'center' });
    if (opts.flash !== false) grid.flashAddress(a);
    grid.focus();
  }

  function gotoExpr(expr: string) {
    const p = parseAddress(expr);
    if (!p) {
      app.toast('warn', `"${expr}" is not an address. Try 0x08001000, 8001000h, #4096 or +0x40.`);
      return;
    }
    const base = cursor >= 0 ? cursor : viewStart;
    const a = p.kind === 'absolute' ? p.value : base + p.delta;
    if (a < 0) return;
    goto(a);
    if (!doc.image.has(a)) {
      const { row, exact } = layout.rowOfAddress(a);
      const near = layout.rowAddress(row);
      if (a < doc.image.start || a >= doc.image.end) app.toast('info', `${fmtAddr(a)} is outside the file (${fmtAddr(doc.image.start)} – ${fmtAddr(doc.image.end - 1)}).`);
      else app.toast('info', `${fmtAddr(a)} is not defined in this file${!exact && near >= 0 ? ' — showing the gap' : ''}.`);
    }
  }

  async function runSearch(q: { hex?: string; text?: string; caseFold?: boolean }) {
    const r = await searchInWorker(doc.id, q);
    if (r.error) {
      app.toast('warn', r.error);
      return { count: 0, capped: false };
    }
    hits = r.matches;
    hitLen = r.patternLength;
    activeHit = -1;
    grid?.setHits(hits, hitLen, -1);
    if (hits.length) stepHit(1);
    return { count: hits.length, capped: hits.length >= 100_000 };
  }

  function clearSearch() {
    hits = new Float64Array(0);
    hitLen = 0;
    activeHit = -1;
    grid?.setHits(hits, 0, -1);
  }

  function stepHit(dir: 1 | -1) {
    if (!hits.length) return;
    // Next hit after the cursor (or wrap).
    if (activeHit < 0) {
      const from = cursor >= 0 ? cursor : viewStart;
      let i = 0;
      while (i < hits.length && hits[i] < from) i++;
      activeHit = dir > 0 ? i % hits.length : (i - 1 + hits.length) % hits.length;
    } else activeHit = (activeHit + dir + hits.length) % hits.length;
    grid?.setHits(hits, hitLen, activeHit);
    goto(hits[activeHit], { select: hitLen, flash: false });
  }

  async function copy(fmt: CopyFormat) {
    const s = sel ?? (cursor >= 0 ? { anchor: cursor, head: cursor } : null);
    if (!s) return;
    if (fmt === 'address') {
      await copyText(fmtAddr(Math.min(s.anchor, s.head)));
      app.toast('ok', 'Address copied');
      return;
    }
    const lo = Math.min(s.anchor, s.head);
    const hi = Math.max(s.anchor, s.head);
    if (hi - lo + 1 > COPY_LIMIT) {
      app.toast('warn', 'Selection is larger than 16 MiB — use Export instead of the clipboard.');
      return;
    }
    const { bytes, undefinedCount } = selectionBytes(doc.image, lo, hi);
    const ok = await copyText(formatBytes(bytes, fmt, lo));
    if (ok) app.toast('ok', `Copied ${bytes.length.toLocaleString()} byte${bytes.length === 1 ? '' : 's'}${undefinedCount ? ` (${undefinedCount} undefined → FF)` : ''}`, undefined, 2500);
    else app.toast('err', 'Clipboard is not available.');
  }

  function exportSel(fmt: ExportFormat) {
    const s = sel ?? null;
    const b = doc.blocks[activeBlock];
    const lo = s ? Math.min(s.anchor, s.head) : b.start;
    const hi = s ? Math.max(s.anchor, s.head) : b.end - 1;
    exportRange(doc.image, lo, hi, fmt, doc.name);
  }

  function selectBlock(i = activeBlock) {
    const b = doc.blocks[i];
    if (!b || !grid) return;
    grid.setSelection({ anchor: b.start, head: b.end - 1 });
    grid.reveal(b.start, 'top');
  }

  onMount(() => {
    const ro = new ResizeObserver(() => (centerW = center.clientWidth));
    ro.observe(center);
    const offs = [
      on('goto', ({ expr }) => gotoExpr(expr)),
      on('focusGrid', () => grid?.focus()),
      on('find', (d) => {
        tab = 'search';
        sidebarOpen = true;
        const q = d?.query?.trim();
        if (q) {
          const isHex = /^[0-9a-f?\s]+$/i.test(q) && q.replace(/\s/g, '').length % 2 === 0;
          void runSearch(isHex ? { hex: q } : { text: q, caseFold: true });
        } else setTimeout(() => document.querySelector<HTMLInputElement>('#search-input')?.focus(), 30);
      }),
      on('copy', ({ format }) => void copy(format)),
      on('exportSel', ({ format }) => exportSel(format)),
      on('selectBlock', () => selectBlock()),
      on('sidebar', ({ tab: t }) => {
        tab = t as typeof tab;
        sidebarOpen = true;
      }),
    ];
    return () => {
      ro.disconnect();
      offs.forEach((f) => f());
    };
  });

  // On a new document: honour a deep link, else land on the first byte; show problems first if any.
  let lastDoc: Doc | null = null;
  $effect(() => {
    if (!grid || doc === lastDoc) return;
    lastDoc = doc;
    clearSearch();
    const h = readHash();
    queueMicrotask(() => {
      if (h.sel && doc.image.start <= h.sel.head && h.sel.head < doc.image.end) {
        grid!.setSelection(h.sel);
        grid!.reveal(h.sel.head, 'center');
        grid!.focus();
      } else if (h.addr !== null && doc.image.start <= h.addr && h.addr < doc.image.end) {
        goto(h.addr);
      } else {
        grid!.setCursor(doc.image.start);
        grid!.focus();
      }
    });
    tab = doc.errorCount || doc.warningCount ? 'problems' : 'file';
    requestAnimationFrame(() => requestAnimationFrame(() => performance.mark('hf:shown')));
  });

  const ready = (g: HexGrid) => (grid = g);
</script>

<div class="view" class:no-insp={!inspectorOpen} class:no-side={!sidebarOpen} class:drawer-side={drawer === 'side'} class:drawer-insp={drawer === 'insp'}>
  <div class="bar">
    <button class="btn ghost icon sm" onclick={toggleSide} title="Toggle sidebar" aria-label="Toggle sidebar">
      <Icon name="layers" size={15} />
    </button>
    <div class="fname" title={doc.name}>
      <span class="name">{doc.name}</span>
      <span class="chip">{doc.format === 'ihex' ? 'Intel HEX' : 'S-record'}</span>
      {#if doc.errorCount}<span class="chip err">{doc.errorCount} error{doc.errorCount === 1 ? '' : 's'}</span>{:else if doc.warningCount}<span class="chip warn">{doc.warningCount} warning{doc.warningCount === 1 ? '' : 's'}</span>{:else}<span class="chip ok">valid</span>{/if}
    </div>
    <div class="rib">
      <Ribbon blocks={doc.blocks} images={[doc.image]} mode={app.colorMode} {viewStart} {viewEnd} onJump={(a) => goto(a, { flash: false })} theme={app.theme} />
    </div>
    <div class="seg small" role="group" aria-label="Overview colouring">
      <button aria-pressed={app.colorMode === 'class'} onclick={() => app.setColorMode('class')} title="Colour by byte class">Class</button>
      <button aria-pressed={app.colorMode === 'entropy'} onclick={() => app.setColorMode('entropy')} title="Colour by entropy (code vs. data vs. compressed/encrypted)">Entropy</button>
    </div>
    <button class="btn ghost icon sm" onclick={toggleInsp} title="Toggle inspector" aria-label="Toggle inspector">
      <Icon name="info" size={15} />
    </button>
  </div>

  {#if drawer}
    <div class="scrim" role="presentation" onclick={() => (drawer = null)}></div>
  {/if}

  {#if sidebarOpen || drawer === 'side'}
    <aside class="side">
      <Sidebar
        {doc}
        bind:tab
        {cursor}
        {activeBlock}
        onGoto={goto}
        onSelectBlock={selectBlock}
        onSearch={runSearch}
        onClearSearch={clearSearch}
        onStep={stepHit}
        hitCount={hits.length}
        {activeHit}
        {hits}
        {hitLen}
      />
    </aside>
  {/if}

  <section class="center" bind:this={center}>
    <div class="gridwrap">
      <HexGridView {source} {columns} byteClasses={app.byteClasses} {callbacks} {ready} />
    </div>
    <div class="mini">
      <Minimap {layout} images={[doc.image]} mode={app.colorMode} {firstRow} {visibleRows} onScrollTo={(r) => grid?.scrollToRow(r)} theme={app.theme} />
    </div>
  </section>

  {#if inspectorOpen || drawer === 'insp'}
    <aside class="insp">
      <Inspector {doc} {cursor} {sel} onCopy={copy} onExport={exportSel} onGoto={goto} />
    </aside>
  {/if}

  <footer class="status">
    <StatusBar image={doc.image} {cursor} {sel} {hover} blocks={doc.blocks} {activeBlock} parseMs={doc.parseMs} fileSize={doc.fileSize} />
  </footer>
</div>

<style>
  .view {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: 300px minmax(0, 1fr) 320px;
    grid-template-rows: auto minmax(0, 1fr) auto;
    grid-template-areas:
      'bar bar bar'
      'side center insp'
      'status status status';
  }
  .view.no-side {
    grid-template-columns: 0 minmax(0, 1fr) 320px;
  }
  .view.no-insp {
    grid-template-columns: 300px minmax(0, 1fr) 0;
  }
  .view.no-side.no-insp {
    grid-template-columns: 0 minmax(0, 1fr) 0;
  }
  .bar {
    grid-area: bar;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 12px 4px;
    border-bottom: 1px solid var(--line);
    background: var(--panel);
  }
  .fname {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    max-width: 34%;
    margin-bottom: 15px;
  }
  .name {
    font-weight: 650;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .rib {
    flex: 1;
    min-width: 120px;
  }
  .bar > .btn,
  .seg.small {
    margin-bottom: 15px;
  }
  .seg.small button {
    height: 22px;
    padding: 0 9px;
    font-size: 12px;
  }
  .side {
    grid-area: side;
    min-height: 0;
    border-right: 1px solid var(--line);
    background: var(--panel);
    overflow: hidden;
  }
  .center {
    grid-area: center;
    display: flex;
    min-height: 0;
    min-width: 0;
  }
  .gridwrap {
    flex: 1;
    min-width: 0;
  }
  .mini {
    flex: none;
    width: 44px;
    border-left: 1px solid var(--line);
  }
  .insp {
    grid-area: insp;
    min-height: 0;
    border-left: 1px solid var(--line);
    background: var(--panel);
    overflow: auto;
  }
  .status {
    grid-area: status;
  }
  .scrim {
    position: fixed;
    inset: 0;
    z-index: 35;
    background: color-mix(in srgb, var(--bg) 35%, transparent);
  }
  @media (max-width: 1280px) {
    .view {
      grid-template-columns: 260px minmax(0, 1fr) 0;
    }
    .insp {
      display: none;
    }
    .view.drawer-insp .insp {
      display: block;
      position: fixed;
      right: 0;
      top: 52px;
      bottom: 26px;
      width: min(340px, 92vw);
      z-index: 40;
      box-shadow: var(--shadow);
      animation: slide-l 0.18s var(--ease);
    }
  }
  @keyframes slide-l {
    from {
      transform: translateX(24px);
      opacity: 0;
    }
  }
  @keyframes slide-r {
    from {
      transform: translateX(-24px);
      opacity: 0;
    }
  }
  @media (max-width: 600px) {
    .mini {
      display: none;
    }
    .rib {
      display: none;
    }
  }
  @media (max-width: 900px) {
    .view,
    .view.no-insp {
      grid-template-columns: 0 minmax(0, 1fr) 0;
    }
    .side {
      display: none;
    }
    .view.drawer-side .side {
      display: block;
      position: fixed;
      left: 0;
      top: 52px;
      bottom: 26px;
      width: min(320px, 90vw);
      z-index: 40;
      box-shadow: var(--shadow);
      animation: slide-r 0.18s var(--ease);
    }
    .fname {
      max-width: 50%;
    }
    .seg.small {
      display: none;
    }
  }
</style>
