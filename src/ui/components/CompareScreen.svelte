<script lang="ts">
  import { onMount } from 'svelte';
  import type { Doc } from '../doc';
  import { app, type CompareResult } from '../state.svelte';
  import { on } from '../bus';
  import { ADDED, MODIFIED, REMOVED, regionAtOrAfter, type Region } from '../../core/diff';
  import { classCounts, REGION_CLASSES, type RegionClass } from '../../core/classify';
  import { hex, int, parseAddress } from '../../core/format';
  import { universalBoardName } from '../../core/universal';
  import type { Block } from '../../core/analyze';
  import type { Column, HexGrid, Selection } from '../grid/engine';
  import { copyText, formatBytes, selectionBytes, COPY_LIMIT, type CopyFormat } from '../clip';
  import { compareMeta } from '../meta';
  import HexGridView from './HexGrid.svelte';
  import Minimap from './Minimap.svelte';
  import Ribbon from './Ribbon.svelte';
  import StatusBar from './StatusBar.svelte';
  import RegionList from './compare/RegionList.svelte';
  import RegionLens from './compare/RegionLens.svelte';
  import SectorMap from './SectorMap.svelte';
  import { markdownReport, regionsCsv } from '../report';
  import { download } from '../clip';
  import { FLASH_LAYOUTS, suggestLayout } from '../../core/flash';
  import Icon from './Icon.svelte';

  interface Props {
    a: Doc;
    b: Doc;
    result: CompareResult;
  }
  let { a, b, result }: Props = $props();

  const layout = $derived(result.layout);
  const regions = $derived(result.payload.regions);
  const infos = $derived(result.payload.infos);
  const counts = $derived(classCounts(infos));
  const stats = $derived(result.payload.stats);
  const source = $derived({ layout, images: [a.image, b.image], diff: { pad: app.pad, regions, infos } });

  // Region class filter: drives the list, N/Shift+N and the overview colours.
  let filter = $state<Set<RegionClass>>(new Set(REGION_CLASSES));
  const REAL_CLASSES: RegionClass[] = ['edit', 'text', 'added', 'removed'];
  const realCount = $derived(counts.edit + counts.text + counts.added + counts.removed);
  /** Share of modified bytes that are moved content or re-link fix-ups (for the header pill). */
  const noiseShare = $derived.by(() => {
    if (!stats.modified) return 0;
    let n = 0;
    for (let i = 0; i < regions.length; i++) if (infos[i].cls === 'moved' || infos[i].cls === 'fixup') n += regions[i].modified;
    return n / stats.modified;
  });
  const visible = $derived.by(() => {
    const out: number[] = [];
    for (let i = 0; i < regions.length; i++) if (filter.has(infos[i].cls)) out.push(i);
    return out;
  });
  const MUTED = 1 << 4;
  const PAD = 1 << 5;
  const painter = $derived({
    kindsIn(s: number, e: number): number {
      let m = 0;
      for (let i = regionAtOrAfter(regions, s); i < regions.length && regions[i].start < e; i++) {
        const c = infos[i].cls;
        if (!filter.has(c)) continue;
        m |= c === 'moved' || c === 'fixup' ? MUTED : c === 'padding' ? PAD : c === 'added' ? 1 << ADDED : c === 'removed' ? 1 << REMOVED : 1 << MODIFIED;
      }
      return m;
    },
  });
  const meta = $derived(compareMeta(a, b, app.hashes));
  const metaDiffs = $derived(meta.filter((m) => !m.same && m.important));
  const identical = $derived(stats.modified + stats.added + stats.removed === 0);

  // Union of both files' blocks for the ribbon.
  const blocks = $derived(mergeBlocks(a.blocks, b.blocks));
  function mergeBlocks(x: Block[], y: Block[]): Block[] {
    const all = [...x, ...y].sort((p, q) => p.start - q.start);
    const out: Block[] = [];
    for (const blk of all) {
      const last = out[out.length - 1];
      if (last && blk.start - last.end < 1024) {
        last.end = Math.max(last.end, blk.end);
        last.defined = Math.max(last.defined, blk.defined);
      } else out.push({ ...blk });
    }
    return out;
  }

  let centerW = $state(1400);
  let center: HTMLElement;
  const columns = $derived<Column[]>(
    centerW >= 1180
      ? [
          { kind: 'hex', side: 0 },
          { kind: 'ascii', side: 0 },
          { kind: 'hex', side: 1 },
          { kind: 'ascii', side: 1 },
        ]
      : centerW >= 900
        ? [
            { kind: 'hex', side: 0 },
            { kind: 'hex', side: 1 },
          ]
        : [
            { kind: 'hex', side: 1 },
            { kind: 'ascii', side: 1 },
          ],
  );
  const singleSide = $derived(columns.every((c) => c.side === 1));

  let grid: HexGrid | null = $state.raw(null);
  let firstRow = $state(0);
  let visibleRows = $state(0);
  let cursor = $state(-1);
  let cursorSide = $state(0);
  let sel = $state<Selection | null>(null);
  let hover = $state<number | null>(null);
  let current = $state(-1);
  let showMeta = $state(false);
  let lensOpen = $state(true);
  let sideOpen = $state(true);
  let drawer = $state<'side' | 'lens' | null>(null);
  function toggleSide() {
    if (window.innerWidth <= 900) drawer = drawer === 'side' ? null : 'side';
    else sideOpen = !sideOpen;
  }
  function toggleLens() {
    if (window.innerWidth <= 1500) drawer = drawer === 'lens' ? null : 'lens';
    else lensOpen = !lensOpen;
  }

  const viewStart = $derived(rowAddr(Math.floor(firstRow)));
  const viewEnd = $derived(rowAddr(Math.min(layout.totalRows - 1, Math.floor(firstRow + visibleRows))) + layout.bytesPerRow);
  function rowAddr(r: number): number {
    for (let k = r; k < Math.min(layout.totalRows, r + 3); k++) {
      const x = layout.rowAddress(k);
      if (x >= 0) return x;
    }
    return Math.max(0, layout.rowAddress(Math.max(0, r - 1)));
  }

  // Region under the cursor (if any) drives the lens.
  const cursorRegion = $derived.by(() => {
    if (cursor < 0) return -1;
    const i = regionAtOrAfter(regions, cursor);
    return i < regions.length && regions[i].start <= cursor ? i : -1;
  });
  const lensRegion = $derived<Region | null>(regions[cursorRegion >= 0 ? cursorRegion : current] ?? null);

  function jumpRegion(i: number) {
    if (!grid || i < 0 || i >= regions.length) return;
    if (drawer === 'side') drawer = null;
    current = i;
    const r = regions[i];
    grid.setSelection({ anchor: r.start, head: r.end - 1 });
    grid.reveal(r.start, 'center');
    grid.flashAddress(r.start);
    grid.focus();
  }

  /** Next/previous region among those passing the filter, relative to the cursor. */
  function step(dir: 1 | -1) {
    const vis = visible;
    if (!vis.length) return;
    // Still on the region we last jumped to: step through the list.
    const curPos = current >= 0 && cursorRegion === current ? vis.indexOf(current) : -1;
    if (curPos >= 0) {
      let p = curPos + dir;
      if (p >= vis.length || p < 0) {
        app.toast('info', dir > 0 ? 'Last region — wrapped to the first.' : 'First region — wrapped to the last.', undefined, 2000);
        p = (p + vis.length) % vis.length;
      }
      jumpRegion(vis[p]);
      return;
    }
    // Otherwise relative to the cursor position.
    const ref = cursor >= 0 ? cursor : viewStart;
    // Position of the first visible region whose start is > ref (next) / ≥ ref.
    let lo = 0;
    let hi = vis.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (regions[vis[mid]].start <= ref) lo = mid + 1;
      else hi = mid;
    }
    let p: number;
    if (dir > 0) {
      p = lo;
      if (p >= vis.length) {
        app.toast('info', 'Last region — wrapped to the first.', undefined, 2000);
        p = 0;
      }
    } else {
      p = lo - 1;
      // Inside a region but past its start → go to its start first.
      if (p >= 0 && regions[vis[p]].start === ref) p--;
      if (p < 0) {
        app.toast('info', 'First region — wrapped to the last.', undefined, 2000);
        p = vis.length - 1;
      }
    }
    jumpRegion(vis[p]);
  }

  const callbacks = {
    onScroll(fr: number, vis: number) {
      firstRow = fr;
      visibleRows = vis;
    },
    onCursor(x: number, side: number) {
      cursor = x;
      cursorSide = side;
    },
    onSelection(s: Selection | null) {
      sel = s;
    },
    onHover(x: number | null) {
      hover = x;
    },
    onCopy(fmt: 'hex' | 'text') {
      void copy(fmt === 'hex' ? 'hex' : 'ascii');
    },
    onKey(e: KeyboardEvent) {
      if ((e.key === 'n' || e.key === 'N') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        step(e.shiftKey ? -1 : 1);
        e.preventDefault();
        return true;
      }
      return false;
    },
  };

  async function copy(fmt: CopyFormat) {
    const s = sel ?? (cursor >= 0 ? { anchor: cursor, head: cursor } : null);
    if (!s) return;
    const lo = Math.min(s.anchor, s.head);
    const hi = Math.max(s.anchor, s.head);
    if (hi - lo + 1 > COPY_LIMIT) {
      app.toast('warn', 'Selection is larger than 16 MiB.');
      return;
    }
    const img = cursorSide === 1 || singleSide ? b.image : a.image;
    const { bytes } = selectionBytes(img, lo, hi);
    if (await copyText(formatBytes(bytes, fmt, lo))) app.toast('ok', `Copied ${bytes.length.toLocaleString()} bytes from ${cursorSide === 1 || singleSide ? 'B' : 'A'}`, undefined, 2200);
  }

  function gotoExpr(expr: string) {
    const p = parseAddress(expr);
    if (!p || !grid) {
      app.toast('warn', `"${expr}" is not an address.`);
      return;
    }
    const x = p.kind === 'absolute' ? p.value : (cursor >= 0 ? cursor : viewStart) + p.delta;
    grid.setCursor(x, { reveal: 'center' });
    grid.flashAddress(x);
    grid.focus();
  }

  onMount(() => {
    const ro = new ResizeObserver(() => (centerW = center.clientWidth));
    ro.observe(center);
    const offs = [
      on('goto', ({ expr }) => gotoExpr(expr)),
      on('focusGrid', () => grid?.focus()),
      on('regionNext', () => step(1)),
      on('regionPrev', () => step(-1)),
      on('copy', ({ format }) => void copy(format)),
    ];
    return () => {
      ro.disconnect();
      offs.forEach((f) => f());
    };
  });

  // New comparison: start on the real changes when there is noise (moved / fix-ups / padding),
  // and land on the first region shown. The filter is reset only when the files change, so it
  // survives re-diffs (pad mode, grouping).
  let lastResult: CompareResult | null = null;
  let lastPair = '';
  $effect(() => {
    if (!grid || result === lastResult) return;
    lastResult = result;
    current = -1;
    const pair = `${a.id}:${b.id}`;
    if (pair !== lastPair) {
      lastPair = pair;
      const c = classCounts(result.payload.infos);
      const real = c.edit + c.text + c.added + c.removed;
      filter = new Set(real > 0 && real < result.payload.regions.length ? REAL_CLASSES : REGION_CLASSES);
    }
    queueMicrotask(() => {
      const first = visible[0];
      if (first !== undefined) jumpRegion(first);
      else {
        grid!.setCursor(layout.rowAddress(0));
        grid!.focus();
      }
    });
  });

  function exportReport(kind: 'md' | 'csv') {
    const stem = `${a.name.replace(/\.[^.]+$/, '')}_vs_${b.name.replace(/\.[^.]+$/, '')}`;
    if (kind === 'csv') {
      download(`${stem}_regions.csv`, regionsCsv(regions, infos), 'text/csv');
      return;
    }
    const flash = app.flashLayout === 'none' ? null : app.flashLayout === 'auto' ? suggestLayout(a.image) : (FLASH_LAYOUTS.find((l) => l.id === app.flashLayout) ?? null);
    download(
      `${stem}_report.md`,
      markdownReport({ a, b, stats, regions, infos, meta, pad: app.pad, regionGap: app.regionGap, flash, spans: result.spans, arch: result.payload.arch }),
      'text/markdown',
    );
  }

  const lensLabel = $derived.by(() => {
    if (!lensRegion) return 'Region';
    const pos = visible.indexOf(lensRegion.index);
    if (filter.size < REGION_CLASSES.length && pos >= 0) return `Change ${pos + 1} of ${visible.length} shown · #${lensRegion.index + 1}`;
    return `Region ${lensRegion.index + 1} of ${regions.length}`;
  });

  const ready = (g: HexGrid) => (grid = g);
</script>

{#snippet board(doc: Doc, slot: 'a' | 'b')}
  {#if doc.universal && doc.universal.boards.length > 1}
    <select
      class="uh mono"
      data-testid="uh-select-{slot}"
      aria-label="Universal Hex image for {slot.toUpperCase()}"
      title="micro:bit Universal Hex: which board's image to compare"
      value={doc.universal.board}
      onchange={(e) => app.selectBoard(slot, Number((e.currentTarget as HTMLSelectElement).value))}
    >
      {#each doc.universal.boards as bd (bd.id)}<option value={bd.id}>0x{hex(bd.id, 4)} {universalBoardName(bd.id)}</option>{/each}
    </select>
  {/if}
{/snippet}

<div class="cmp" class:no-lens={!lensOpen} class:no-side={!sideOpen} class:drawer-side={drawer === 'side'} class:drawer-lens={drawer === 'lens'}>
  <div class="bar">
    <button class="btn ghost icon sm" onclick={toggleSide} title="Toggle region list" aria-label="Toggle region list"><Icon name="layers" size={15} /></button>
    <div class="files">
      <span class="tag a">A</span><span class="fn" title={a.name}>{a.name}</span>{@render board(a, 'a')}
      <button class="btn ghost icon sm" onclick={() => app.swap()} title="Swap A and B" aria-label="Swap A and B"><Icon name="swap" size={14} /></button>
      <span class="tag b">B</span><span class="fn" title={b.name}>{b.name}</span>{@render board(b, 'b')}
    </div>
    <div class="stats" data-testid="cmp-stats" data-modified={stats.modified} data-added={stats.added} data-removed={stats.removed} data-same={stats.same} data-regions={regions.length}>
      {#if identical}
        <span class="chip ok"><Icon name="check" size={12} /> identical images</span>
      {:else}
        {#if stats.modified}
          <span class="chip mod" title="Bytes present in both files with different values{noiseShare > 0.005 ? ` — ${Math.floor(noiseShare * 100)}% of them are moved content or re-link fix-ups` : ''}">
            ~{int(stats.modified)} modified{#if noiseShare >= 0.5} · {Math.floor(noiseShare * 100)}% moved/re-linked{/if}
          </span>
        {/if}
        {#if stats.added}<span class="chip add" title="Bytes only in B">+{int(stats.added)} added</span>{/if}
        {#if stats.removed}<span class="chip rem" title="Bytes only in A">−{int(stats.removed)} removed</span>{/if}
        <span class="chip" title="Change regions (changes closer than {app.regionGap} bytes are grouped)">
          {int(regions.length)} regions{#if counts.moved + counts.fixup + counts.padding} · <b class="real">{int(realCount)} real</b>{/if}
        </span>
      {/if}
      {#if metaDiffs.length}
        <button class="chip warn metabtn" onclick={() => (showMeta = !showMeta)} title="File-level differences">
          <Icon name="alert" size={12} /> {metaDiffs.map((m) => m.label.toLowerCase()).join(', ')} differ{metaDiffs.length === 1 ? 's' : ''}
        </button>
      {/if}
    </div>
    <div class="opts">
      <label class="opt" title="Erased flash reads 0xFF: treat bytes missing from one file as 0xFF so padded and unpadded builds compare equal">
        <input type="checkbox" checked={app.pad !== null} onchange={(e) => app.setPad((e.currentTarget as HTMLInputElement).checked ? 0xff : null)} />
        missing = FF
      </label>
      <label class="opt" title="Group changes separated by at most this many unchanged bytes into one region">
        group ≤
        <select value={app.regionGap} onchange={(e) => app.setRegionGap(Number((e.currentTarget as HTMLSelectElement).value))}>
          {#each [0, 4, 16, 64, 256] as g (g)}<option value={g}>{g} B</option>{/each}
        </select>
      </label>
      <button class="btn sm" onclick={() => (showMeta = !showMeta)} aria-pressed={showMeta}>File info</button>
      <button class="btn sm" onclick={() => exportReport('md')} title="Download a Markdown summary: facts, file-level differences, flash sectors, real changes"><Icon name="download" size={13} /> Report</button>
      <button class="btn sm" onclick={() => exportReport('csv')} title="Download every change region as CSV"><Icon name="download" size={13} /> CSV</button>
      <button class="btn ghost icon sm" onclick={toggleLens} title="Toggle region details" aria-label="Toggle region details"><Icon name="info" size={15} /></button>
    </div>
  </div>

  {#if showMeta}
    <div class="meta">
      <table>
        <thead><tr><th></th><th><span class="tag a">A</span></th><th><span class="tag b">B</span></th></tr></thead>
        <tbody>
          {#each meta as m (m.label)}
            <tr class:diff={!m.same}><th>{m.label}</th><td class="mono">{m.a}</td><td class="mono">{m.b}</td></tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}

  <div class="rib">
    <Ribbon {blocks} images={[a.image, b.image]} spans={painter} {viewStart} {viewEnd} onJump={(x) => grid?.reveal(x, 'center')} theme={app.theme} />
  </div>

  {#if drawer}
    <div class="scrim" role="presentation" onclick={() => (drawer = null)}></div>
  {/if}

  <aside class="side">
    <div class="flashbox">
      <SectorMap images={[a.image, b.image]} spans={result.spans} onJump={(x) => grid?.setCursor(x, { reveal: 'center' })} />
    </div>
    <RegionList {regions} {infos} arch={result.payload.arch} {visible} {filter} {counts} {current} activeAt={cursorRegion} onJump={jumpRegion} onFilter={(f) => (filter = f)} {identical} />
  </aside>

  <section class="center" bind:this={center}>
    <div class="gridwrap">
      <HexGridView {source} {columns} byteClasses={app.byteClasses} {callbacks} {ready} />
    </div>
    <div class="mini">
      <Minimap {layout} images={[a.image, b.image]} spans={painter} {firstRow} {visibleRows} onScrollTo={(r) => grid?.scrollToRow(r)} theme={app.theme} />
    </div>
  </section>

  {#if lensOpen || drawer === 'lens'}
    <aside class="lens">
      <RegionLens {a} {b} region={lensRegion} info={lensRegion ? infos[lensRegion.index] : null} index={lensRegion ? lensRegion.index : -1} total={regions.length} label={lensLabel} onStep={step} onGoto={(x) => grid?.setCursor(x, { reveal: 'center' })} />
    </aside>
  {/if}

  <footer class="status">
    <StatusBar image={a.image} other={b.image} {cursor} {sel} {hover} blocks={[]} activeBlock={-1} extra={result.payload.ms ? `diffed in ${result.payload.ms.toFixed(1)} ms` : ''} />
  </footer>
</div>

<style>
  .cmp {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: 290px minmax(0, 1fr) 330px;
    grid-template-rows: auto auto auto minmax(0, 1fr) auto;
    grid-template-areas:
      'bar bar bar'
      'meta meta meta'
      'rib rib rib'
      'side center lens'
      'status status status';
  }
  .cmp.no-lens {
    grid-template-columns: 290px minmax(0, 1fr) 0;
  }
  .cmp.no-side {
    grid-template-columns: 0 minmax(0, 1fr) 330px;
  }
  .cmp.no-side.no-lens {
    grid-template-columns: 0 minmax(0, 1fr) 0;
  }
  .cmp.no-side .side {
    display: none;
  }
  .scrim {
    position: fixed;
    inset: 0;
    z-index: 35;
    background: color-mix(in srgb, var(--bg) 35%, transparent);
  }
  .bar {
    grid-area: bar;
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 8px 12px;
    background: var(--panel);
    border-bottom: 1px solid var(--line);
    flex-wrap: wrap;
  }
  .files {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
  }
  .uh {
    height: 24px;
    padding: 0 4px;
    font-size: 11px;
    color: var(--text-dim);
    background: var(--panel-2);
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
  }
  .fn {
    font-weight: 650;
    max-width: 240px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tag {
    display: inline-grid;
    place-items: center;
    width: 20px;
    height: 20px;
    border-radius: 5px;
    font-size: 11px;
    font-weight: 800;
    color: #061018;
    flex: none;
  }
  .tag.a {
    background: linear-gradient(135deg, #22d3ee, #60a5fa);
  }
  .tag.b {
    background: linear-gradient(135deg, #a78bfa, #f472b6);
  }
  .stats {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .stats .chip {
    height: 22px;
    font-size: 12px;
  }
  .real {
    color: var(--text);
  }
  .metabtn {
    border: none;
    cursor: pointer;
  }
  .opts {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 12px;
    font-size: 12.5px;
    color: var(--text-dim);
  }
  .opt {
    display: flex;
    align-items: center;
    gap: 5px;
    white-space: nowrap;
  }
  .opt select {
    height: 24px;
    border-radius: 5px;
    border: 1px solid var(--line-strong);
    background: var(--bg);
    font-size: 12px;
  }
  .meta {
    grid-area: meta;
    padding: 10px 16px 12px;
    background: var(--panel-2);
    border-bottom: 1px solid var(--line);
    overflow-x: auto;
  }
  .meta table {
    border-collapse: collapse;
    font-size: 12.5px;
  }
  .meta th,
  .meta td {
    padding: 3px 14px 3px 0;
    text-align: left;
    white-space: nowrap;
  }
  .meta tbody th {
    color: var(--text-faint);
    font-weight: 500;
  }
  .meta tr.diff td {
    color: var(--d-mod);
    font-weight: 600;
  }
  .rib {
    grid-area: rib;
    padding: 8px 12px 0;
    background: var(--panel);
    border-bottom: 1px solid var(--line);
  }
  .side {
    grid-area: side;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    border-right: 1px solid var(--line);
    background: var(--panel);
  }
  .flashbox {
    flex: none;
    padding: 10px 10px 4px;
    border-bottom: 1px solid var(--line);
    max-height: 42%;
    overflow: auto;
  }
  .side :global(.rl) {
    flex: 1;
    min-height: 0;
  }
  .center {
    grid-area: center;
    display: flex;
    min-width: 0;
    min-height: 0;
  }
  .gridwrap {
    flex: 1;
    min-width: 0;
  }
  .mini {
    width: 44px;
    flex: none;
    border-left: 1px solid var(--line);
  }
  .lens {
    grid-area: lens;
    min-height: 0;
    overflow: auto;
    border-left: 1px solid var(--line);
    background: var(--panel);
  }
  .status {
    grid-area: status;
  }
  @media (max-width: 1500px) {
    .cmp,
    .cmp.no-lens {
      grid-template-columns: 290px minmax(0, 1fr) 0;
    }
    .cmp.no-side {
      grid-template-columns: 0 minmax(0, 1fr) 0;
    }
    .lens {
      display: none;
    }
    .cmp.drawer-lens .lens {
      display: block;
      position: fixed;
      right: 0;
      top: 52px;
      bottom: 26px;
      width: min(360px, 92vw);
      z-index: 40;
      box-shadow: var(--shadow);
    }
  }
  @media (max-width: 900px) {
    .cmp,
    .cmp.no-lens,
    .cmp.no-side {
      grid-template-columns: 0 minmax(0, 1fr) 0;
    }
    .side {
      display: none;
    }
    .cmp.drawer-side .side {
      display: block;
      position: fixed;
      left: 0;
      top: 52px;
      bottom: 26px;
      width: min(320px, 90vw);
      z-index: 40;
      box-shadow: var(--shadow);
    }
    .opts {
      margin-left: 0;
    }
  }
</style>
