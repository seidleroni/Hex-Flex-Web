<script lang="ts">
  import type { Doc } from '../../doc';
  import type { Region } from '../../../core/diff';
  import { classify, MODIFIED, ADDED, REMOVED } from '../../../core/diff';
  import { explainRegion } from '../../../core/explain';
  import type { RegionInfo } from '../../../core/classify';
  import { HEX2, addr, hex, int, size } from '../../../core/format';
  import { app } from '../../state.svelte';
  import Icon from '../Icon.svelte';

  interface Props {
    a: Doc;
    b: Doc;
    region: Region | null;
    info: RegionInfo | null;
    index: number;
    total: number;
    /** Header text, e.g. "Region 3 of 7 shown · #306". */
    label: string;
    onStep: (dir: 1 | -1) => void;
    onGoto: (x: number) => void;
  }
  let { a, b, region, info, total, label, onStep, onGoto }: Props = $props();

  const ex = $derived(region ? explainRegion(a.image, b.image, region) : null);

  // Up to 64 bytes side by side, 8 per line.
  const lines = $derived.by(() => {
    if (!region) return [];
    const start = region.start - (region.start % 8);
    const end = Math.min(region.end, start + 64);
    const out: Array<{ addr: number; cells: Array<{ a: string; b: string; k: number }> }> = [];
    for (let row = start; row < end; row += 8) {
      const cells = [];
      for (let i = 0; i < 8; i++) {
        const x = row + i;
        const va = a.image.get(x);
        const vb = b.image.get(x);
        const k = x < region.start || x >= region.end ? -2 : classify(va, va >= 0, vb, vb >= 0, app.pad);
        cells.push({ a: va < 0 ? '··' : HEX2[va], b: vb < 0 ? '··' : HEX2[vb], k });
      }
      out.push({ addr: row, cells });
    }
    return out;
  });
  const cls = (k: number) => (k === MODIFIED ? 'm' : k === ADDED ? 'a' : k === REMOVED ? 'r' : k === -2 ? 'out' : '');
</script>

<div class="lens">
  <div class="head">
    <span class="section-title">{label}</span>
    <div class="nav">
      <button class="btn sm icon" onclick={() => onStep(-1)} disabled={!total} title="Previous region (Shift+N)" aria-label="Previous region"><Icon name="up" size={14} /></button>
      <button class="btn sm icon" onclick={() => onStep(1)} disabled={!total} title="Next region (N)" aria-label="Next region"><Icon name="down" size={14} /></button>
    </div>
  </div>

  {#if region}
    <div class="range mono">
      <button class="lnk" onclick={() => onGoto(region.start)}>{addr(region.start)}</button> – {addr(region.end - 1)}
    </div>
    <div class="dim">{size(region.end - region.start)} span · {region.spans} run{region.spans === 1 ? '' : 's'}</div>
    <div class="chips">
      {#if region.modified}<span class="chip mod">~{int(region.modified)} modified</span>{/if}
      {#if region.added}<span class="chip add">+{int(region.added)} added</span>{/if}
      {#if region.removed}<span class="chip rem">−{int(region.removed)} removed</span>{/if}
    </div>

    {#if info?.cls === 'fixup'}
      <div class="explain" data-testid="explain" data-kind="fixup">
        <div class="ex-t"><Icon name="hash" size={14} /> Re-link fix-up</div>
        {#if info.branch}
          <p>
            Thumb-2 <b class="mono">{info.branch.kind.toUpperCase()}</b> at <span class="mono">{addr(info.branch.at)}</span> now targets
            <span class="mono">{addr(info.branch.targetB)}</span> instead of <span class="mono">{addr(info.branch.targetA)}</span>
            ({info.delta! > 0 ? '+' : '−'}0x{hex(Math.abs(info.delta!), 1)}) — the callee moved; the call itself is unchanged.
          </p>
        {:else}
          <p>
            Every change here is a 32-bit value shifted by a delta that recurs across the diff
            (<b class="mono">{info.delta! > 0 ? '+' : '−'}0x{hex(Math.abs(info.delta!), 1)}</b> first) — pointers, literal-pool entries or
            offsets re-linked because code or data moved, not new logic.
          </p>
        {/if}
      </div>
    {:else if ex && ex.kind !== 'bytes'}
      <div class="explain" data-testid="explain" data-kind={ex.kind}>
        {#if ex.kind === 'shift'}
          <div class="ex-t"><Icon name="sparkle" size={14} /> Moved content</div>
          <p>
            {#if info?.residual !== undefined && info.cls === 'edit'}<b>Contains real changes.</b>{/if}
            {Math.round(ex.ratio * 100)}% of this region is A's content shifted by
            <b class="mono">{ex.shift > 0 ? '+' : '−'}{Math.abs(ex.shift)} (0x{hex(Math.abs(ex.shift), 1)})</b> bytes — something was
            {ex.shift > 0 ? 'inserted' : 'removed'} at or before {addr(region.start)}, so most of these "changes" are the same bytes at new addresses.
            {#if info?.residual !== undefined}
              {info.residual === 0 ? 'Nothing else differs after aligning.' : `${int(info.residual)} byte${info.residual === 1 ? '' : 's'} still differ after aligning (re-linked calls excluded) — shown in amber.`}
            {/if}
          </p>
        {:else if ex.kind === 'string'}
          <div class="ex-t"><Icon name="text" size={14} /> Text changed</div>
          <div class="str mono"><span class="tag a">A</span> “{ex.a}”</div>
          <div class="str mono"><span class="tag b">B</span> “{ex.b}”</div>
        {:else if ex.kind === 'word'}
          <div class="ex-t"><Icon name="hash" size={14} /> 32-bit word at {addr(ex.address)}</div>
          <div class="str mono"><span class="tag a">A</span> {ex.a === null ? '—' : `0x${hex(ex.a)} (${ex.a})`}</div>
          <div class="str mono"><span class="tag b">B</span> {ex.b === null ? '—' : `0x${hex(ex.b)} (${ex.b})`}</div>
          {#if ex.a !== null && ex.b !== null}<div class="dim">Δ = {ex.b - ex.a > 0 ? '+' : ''}{ex.b - ex.a}</div>{/if}
        {:else if ex.kind === 'fill'}
          <div class="ex-t"><Icon name="layers" size={14} /> Fill</div>
          <p>Only {ex.side === 'a' ? 'A' : 'B'} has bytes here, all <b class="mono">0x{hex(ex.value, 2)}</b>{ex.value === 0xff ? ' (erased flash)' : ''}. Enable “missing = FF” to ignore padding differences.</p>
        {/if}
      </div>
    {/if}

    <div class="bytes mono">
      {#each lines as l (l.addr)}
        <div class="bl">
          <span class="ad">{hex(l.addr)}</span>
          <span class="side"><span class="tag a sm">A</span>{#each l.cells as c, i (i)}<i class={cls(c.k)}>{c.a}</i>{/each}</span>
        </div>
        <div class="bl">
          <span class="ad"></span>
          <span class="side"><span class="tag b sm">B</span>{#each l.cells as c, i (i)}<i class={cls(c.k)}>{c.b}</i>{/each}</span>
        </div>
      {/each}
      {#if region.end - region.start > 64}<div class="dim more">… {size(region.end - region.start - 64)} more in the grid</div>{/if}
    </div>
  {:else}
    <p class="dim pad">{total ? 'Move the cursor into a change region, or press N.' : 'No differences.'}</p>
  {/if}
</div>

<style>
  .lens {
    padding: 10px 14px 24px;
    font-size: 12.5px;
  }
  .head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 10px;
  }
  .nav {
    display: flex;
    gap: 4px;
  }
  .range {
    font-size: 14px;
    font-weight: 600;
  }
  .lnk {
    border: none;
    background: none;
    padding: 0;
    color: var(--accent);
    font: inherit;
  }
  .dim {
    color: var(--text-faint);
  }
  .pad {
    padding: 8px 0;
  }
  .chips {
    display: flex;
    gap: 5px;
    flex-wrap: wrap;
    margin: 10px 0;
  }
  .explain {
    padding: 10px 12px;
    border-radius: 9px;
    border: 1px solid var(--line);
    background: linear-gradient(135deg, color-mix(in srgb, var(--accent) 7%, transparent), color-mix(in srgb, var(--accent-2) 7%, transparent));
    margin-bottom: 12px;
  }
  .ex-t {
    display: flex;
    align-items: center;
    gap: 6px;
    font-weight: 650;
    margin-bottom: 6px;
  }
  .ex-t :global(svg) {
    color: var(--accent-2);
  }
  .explain p {
    margin: 0;
    line-height: 1.55;
    color: var(--text-dim);
  }
  .str {
    display: flex;
    gap: 6px;
    align-items: baseline;
    margin: 3px 0;
    overflow-wrap: anywhere;
  }
  .tag {
    display: inline-grid;
    place-items: center;
    width: 16px;
    height: 16px;
    border-radius: 4px;
    font-size: 9.5px;
    font-weight: 800;
    color: #061018;
    flex: none;
    font-family: var(--font-ui);
  }
  .tag.a {
    background: linear-gradient(135deg, #22d3ee, #60a5fa);
  }
  .tag.b {
    background: linear-gradient(135deg, #a78bfa, #f472b6);
  }
  .tag.sm {
    margin-right: 6px;
  }
  .bytes {
    font-size: 11.5px;
  }
  .bl {
    display: flex;
    gap: 8px;
    line-height: 19px;
  }
  .bl:nth-child(4n + 2) {
    margin-bottom: 5px;
  }
  .ad {
    width: 8ch;
    color: var(--text-faint);
    flex: none;
  }
  .side {
    display: flex;
    align-items: center;
  }
  .side i {
    font-style: normal;
    width: 2.6ch;
    text-align: center;
    border-radius: 3px;
  }
  i.m {
    background: var(--d-mod-bg);
    color: var(--d-mod);
  }
  i.a {
    background: var(--d-add-bg);
    color: var(--d-add);
  }
  i.r {
    background: var(--d-rem-bg);
    color: var(--d-rem);
  }
  i.out {
    color: var(--text-ghost);
  }
  .more {
    margin-top: 6px;
  }
</style>
