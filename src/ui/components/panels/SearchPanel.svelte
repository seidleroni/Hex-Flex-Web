<script lang="ts">
  import type { MemoryImage } from '../../../core/image';
  import { HEX2, hex } from '../../../core/format';
  import Icon from '../Icon.svelte';

  interface Props {
    onSearch: (q: { hex?: string; text?: string; caseFold?: boolean }) => Promise<{ count: number; capped: boolean }>;
    onClearSearch: () => void;
    onStep: (dir: 1 | -1) => void;
    onGoto: (a: number, opts?: { select?: number; flash?: boolean }) => void;
    hitCount: number;
    activeHit: number;
    hits: Float64Array;
    hitLen: number;
    cursor: number;
    image: MemoryImage;
  }
  let { onSearch, onClearSearch, onStep, onGoto, hitCount, activeHit, hits, hitLen, image }: Props = $props();

  let mode = $state<'hex' | 'text'>('hex');
  let query = $state('');
  let caseFold = $state(true);
  let busy = $state(false);
  let status = $state('');

  // Guess the mode from what is typed: anything that is not hex/wildcards is text.
  $effect(() => {
    if (query && !/^[\s0-9a-fA-F?,x]*$/.test(query)) mode = 'text';
  });

  async function submit(e: Event) {
    e.preventDefault();
    if (!query.trim()) {
      onClearSearch();
      status = '';
      return;
    }
    busy = true;
    const t0 = performance.now();
    const r = await onSearch(mode === 'hex' ? { hex: query } : { text: query, caseFold });
    busy = false;
    status = r.count ? `${r.count.toLocaleString()}${r.capped ? '+' : ''} matches · ${(performance.now() - t0).toFixed(0)} ms` : 'No matches';
  }

  function preview(a: number): string {
    const b = image.slice(a, Math.min(hitLen + 6, 16));
    return Array.from(b, (x) => HEX2[x]).join(' ');
  }
</script>

<div class="panel">
  <form onsubmit={submit}>
    <div class="row">
      <input id="search-input" class="input mono" placeholder={mode === 'hex' ? 'DE AD ?? EF' : 'text to find'} bind:value={query} autocomplete="off" spellcheck="false" aria-label="Search pattern" />
      <button class="btn primary icon" type="submit" disabled={busy} aria-label="Search"><Icon name="search" size={15} /></button>
    </div>
    <div class="row opts">
      <div class="seg" role="group" aria-label="Search mode">
        <button type="button" aria-pressed={mode === 'hex'} onclick={() => (mode = 'hex')}>Hex</button>
        <button type="button" aria-pressed={mode === 'text'} onclick={() => (mode = 'text')}>Text</button>
      </div>
      {#if mode === 'text'}
        <label class="chk"><input type="checkbox" bind:checked={caseFold} /> Ignore case</label>
      {:else}
        <span class="tip">?? = any byte · ? = any nibble</span>
      {/if}
    </div>
  </form>

  {#if hitCount}
    <div class="nav">
      <span>{status}</span>
      <div class="navbtns">
        <button class="btn sm icon" onclick={() => onStep(-1)} title="Previous (Shift+F3)" aria-label="Previous match"><Icon name="up" size={14} /></button>
        <button class="btn sm icon" onclick={() => onStep(1)} title="Next (F3)" aria-label="Next match"><Icon name="down" size={14} /></button>
      </div>
    </div>
    <ul class="list">
      {#each Array.from(hits.subarray(0, 500)) as a, i (i)}
        <li>
          <button class:on={i === activeHit} onclick={() => onGoto(a, { select: hitLen, flash: false })}>
            <span class="a mono">{hex(a)}</span>
            <span class="p mono">{preview(a)}</span>
          </button>
        </li>
      {/each}
    </ul>
    {#if hitCount > 500}<p class="hint">Showing the first 500 — use F3 to step through all.</p>{/if}
  {:else if status}
    <p class="hint">{status}</p>
  {:else}
    <p class="hint">Find byte patterns or text in the defined data. Matches never span holes. Press <span class="kbd">F3</span> in the grid to step.</p>
  {/if}
</div>

<style>
  .panel {
    padding: 10px 10px 20px;
  }
  .row {
    display: flex;
    gap: 6px;
  }
  .row .input {
    flex: 1;
    min-width: 0;
  }
  .opts {
    margin-top: 8px;
    align-items: center;
    justify-content: space-between;
  }
  .seg button {
    height: 22px;
    padding: 0 10px;
    font-size: 12px;
  }
  .chk {
    font-size: 12px;
    color: var(--text-dim);
    display: flex;
    align-items: center;
    gap: 5px;
  }
  .tip {
    font-size: 11px;
    color: var(--text-faint);
  }
  .nav {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin: 12px 2px 6px;
    font-size: 12px;
    color: var(--text-dim);
  }
  .navbtns {
    display: flex;
    gap: 4px;
  }
  .hint {
    margin: 12px 4px;
    font-size: 12px;
    color: var(--text-faint);
    line-height: 1.6;
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .list button {
    display: flex;
    gap: 10px;
    width: 100%;
    padding: 4px 6px;
    border: none;
    border-radius: 5px;
    background: none;
    text-align: left;
    font-size: 12px;
  }
  .list button:hover {
    background: var(--panel-3);
  }
  .list button.on {
    background: var(--hit-bg);
  }
  .a {
    color: var(--text-dim);
  }
  .p {
    color: var(--text-faint);
    white-space: nowrap;
    overflow: hidden;
  }
</style>
