<script lang="ts">
  import type { Region } from '../../../core/diff';
  import type { Arch, RegionClass, RegionInfo } from '../../../core/classify';
  import { archNote, REGION_CLASSES } from '../../../core/classify';
  import { hex, size } from '../../../core/format';

  interface Props {
    regions: Region[];
    infos: RegionInfo[];
    arch: Arch;
    /** Indices of regions passing the filter, in address order. */
    visible: number[];
    filter: Set<RegionClass>;
    counts: Record<RegionClass, number>;
    current: number;
    activeAt: number;
    identical: boolean;
    onJump: (i: number) => void;
    onFilter: (f: Set<RegionClass>) => void;
  }
  let { regions, infos, arch, visible, filter, counts, current, activeAt, identical, onJump, onFilter }: Props = $props();

  const CLASS_LABEL: Record<RegionClass, string> = {
    edit: 'Edits',
    text: 'Text',
    added: 'Added',
    removed: 'Removed',
    moved: 'Moved',
    fixup: 'Fix-ups',
    padding: 'Padding',
  };
  const TIP: Record<RegionClass, string> = {
    edit: 'Bytes that changed in place — the changes worth reading',
    text: 'A printable string changed',
    added: 'Data only in B',
    removed: 'Data only in A',
    moved: "Mostly A's bytes at a constant shift — content moved by an insertion/deletion",
    fixup: 'A single word changed by a delta that recurs across the diff — pointers/branches re-linked after a move',
    padding: 'Only one side has bytes here and they are 0xFF/0x00 fill',
  };

  function toggle(c: RegionClass, solo: boolean) {
    if (solo) {
      onFilter(new Set(filter.size === 1 && filter.has(c) ? REGION_CLASSES : [c]));
      return;
    }
    const f = new Set(filter);
    if (f.has(c)) f.delete(c);
    else f.add(c);
    onFilter(f);
  }
  const noise = $derived(counts.moved + counts.fixup + counts.padding);
  const allOn = $derived(filter.size === REGION_CLASSES.length);

  // Window the list around the active region so huge diffs stay light.
  const WINDOW = 800;
  const focusPos = $derived.by(() => {
    const target = activeAt >= 0 ? activeAt : current;
    if (target < 0) return 0;
    let lo = 0;
    let hi = visible.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (visible[mid] < target) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  });
  const from = $derived(Math.max(0, Math.min(visible.length - WINDOW, focusPos - WINDOW / 2)));
  const shown = $derived(visible.slice(from, from + WINDOW));
  let list: HTMLOListElement | undefined = $state();

  $effect(() => {
    const i = activeAt >= 0 ? activeAt : current;
    if (i < 0 || !list) return;
    list.querySelector<HTMLElement>(`[data-i="${i}"]`)?.scrollIntoView({ block: 'nearest' });
  });

  function note(r: Region, info: RegionInfo): string {
    switch (info.cls) {
      case 'moved':
        return `shift ${info.shift! > 0 ? '+' : '−'}0x${Math.abs(info.shift!).toString(16).toUpperCase()}`;
      case 'fixup':
        return `Δ ${info.delta! > 0 ? '+' : '−'}0x${Math.abs(info.delta!).toString(16).toUpperCase()}`;
      case 'text':
        return `“${info.b}”`;
      default:
        return [r.modified ? `~${r.modified}` : '', r.added ? `+${r.added}` : '', r.removed ? `−${r.removed}` : ''].filter(Boolean).join(' ');
    }
  }
  const short = (n: number) => size(n).replace(/\.(\d)\d /, '.$1 ');
  // Log-scaled size bar: 1 B → 2 px … 64 KiB+ → full width.
  const barW = (n: number) => Math.max(4, Math.min(100, (Math.log2(n + 1) / 16) * 100));
</script>

<div class="rl">
  <div class="head">
    <span class="section-title">Change regions</span>
    <span class="n">{visible.length.toLocaleString()}{visible.length !== regions.length ? ` / ${regions.length.toLocaleString()}` : ''}</span>
  </div>
  {#if identical}
    <div class="same">
      <div class="big">≡</div>
      <b>The images are identical.</b>
      <p>Every defined byte matches. Check “File info” for differences outside the data (start address, records, line endings).</p>
    </div>
  {:else}
    <div class="filters" role="group" aria-label="Filter regions by class">
      {#each REGION_CLASSES as c (c)}
        {#if counts[c]}
          <button class="f {c}" aria-pressed={filter.has(c)} title="{TIP[c]}. Alt+click to show only this class." onclick={(e) => toggle(c, e.altKey)}>
            <span class="dot"></span>{CLASS_LABEL[c]} <b>{counts[c].toLocaleString()}</b>
          </button>
        {/if}
      {/each}
    </div>
    {#if noise > 0}
      <button class="quick" onclick={() => onFilter(new Set(allOn ? (['edit', 'text', 'added', 'removed'] as RegionClass[]) : REGION_CLASSES))}>
        {allOn ? `Hide ${noise.toLocaleString()} moved / fix-up / padding regions` : 'Show all regions'}
      </button>
    {/if}
    <p class="hint arch" data-testid="arch-note" data-arch={arch}>{archNote(arch)}</p>
    <p class="hint"><span class="kbd">N</span> / <span class="kbd">Shift</span><span class="kbd">N</span> step through the regions shown</p>
    {#if from > 0}<p class="more">… {from.toLocaleString()} earlier</p>{/if}
    <ol bind:this={list}>
      {#each shown as i (i)}
        {@const r = regions[i]}
        {@const info = infos[i]}
        <li data-i={i}>
          <button class:cur={i === current} class:at={i === activeAt} onclick={() => onJump(i)} title="{note(r, info)}
{TIP[info.cls]}">
            <span class="idx">{i + 1}</span>
            <span class="mono addr">{hex(r.start)}</span>
            <span class="sz mono">{short(r.end - r.start)}</span>
            <span class="meta">
              <span class="cls {info.cls}">{CLASS_LABEL[info.cls].replace(/s$/, '').replace('Fix-up', 'fix-up').toLowerCase()}</span>
              <span class="note mono">{note(r, info)}</span>
            </span>
            <span class="bar {info.cls}" style="width:{barW(r.end - r.start)}%"></span>
          </button>
        </li>
      {/each}
    </ol>
    {#if from + WINDOW < visible.length}<p class="more">… {(visible.length - from - WINDOW).toLocaleString()} more</p>{/if}
  {/if}
</div>

<style>
  .rl {
    height: 100%;
    overflow: auto;
    padding: 10px 8px 20px;
  }
  .head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 0 4px;
  }
  .n {
    font-size: 12px;
    color: var(--text-dim);
    font-weight: 600;
  }
  .filters {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin: 10px 2px 6px;
  }
  .f {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 22px;
    padding: 0 8px;
    border-radius: 999px;
    border: 1px solid var(--line-strong);
    background: transparent;
    color: var(--text-dim);
    font-size: 11.5px;
  }
  .f b {
    font-weight: 650;
    color: var(--text);
  }
  /* Off: muted but still readable (it is an active toggle, not a disabled control). */
  .f[aria-pressed='false'] {
    color: var(--text-faint);
    text-decoration: line-through;
    border-style: dashed;
  }
  .f[aria-pressed='false'] b {
    color: var(--text-faint);
  }
  .f[aria-pressed='false'] .dot {
    opacity: 0.35;
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--c);
  }
  .edit,
  .text {
    --c: var(--d-mod);
  }
  .added {
    --c: var(--d-add);
  }
  .removed {
    --c: var(--d-rem);
  }
  .moved {
    --c: var(--d-move);
  }
  .fixup {
    --c: var(--d-fix);
  }
  .padding {
    --c: var(--text-faint);
  }
  .quick {
    margin: 0 2px 4px;
    border: none;
    background: none;
    padding: 2px 0;
    color: var(--accent);
    font-size: 12px;
    text-align: left;
  }
  .hint,
  .more {
    margin: 4px 4px 8px;
    font-size: 11.5px;
    color: var(--text-faint);
  }
  ol {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  li button {
    position: relative;
    display: grid;
    grid-template-columns: 26px 64px 62px minmax(0, 1fr);
    align-items: center;
    gap: 6px;
    width: 100%;
    height: 27px;
    padding: 0 6px;
    border: 1px solid transparent;
    border-radius: 6px;
    background: none;
    text-align: left;
    font-size: 12px;
    overflow: hidden;
  }
  li button:hover {
    background: var(--panel-2);
  }
  li button.at {
    background: var(--panel-3);
  }
  li button.cur {
    border-color: var(--accent);
  }
  .idx {
    font-size: 10.5px;
    color: var(--text-faint);
    text-align: right;
  }
  .addr {
    color: var(--text);
  }
  .sz {
    color: var(--text-dim);
    font-size: 11px;
    text-align: right;
    white-space: nowrap;
  }
  .meta {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .cls {
    flex: none;
    padding: 0 6px;
    border-radius: 4px;
    font-size: 10.5px;
    font-weight: 650;
    color: var(--c);
    background: color-mix(in srgb, var(--c) 14%, transparent);
  }
  .note {
    min-width: 0;
    color: var(--text-faint);
    font-size: 11px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .bar {
    position: absolute;
    left: 6px;
    bottom: 1px;
    height: 2px;
    border-radius: 2px;
    background: var(--c);
    opacity: 0.55;
  }
  .same {
    padding: 30px 12px;
    text-align: center;
  }
  .same .big {
    font-size: 40px;
    line-height: 1;
    color: var(--ok);
    margin-bottom: 8px;
  }
  .same p {
    color: var(--text-faint);
    font-size: 12.5px;
    line-height: 1.55;
  }
</style>
