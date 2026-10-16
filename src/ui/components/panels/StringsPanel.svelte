<script lang="ts">
  import type { Doc } from '../../doc';
  import type { FoundString } from '../../../core/search';
  import { stringsInWorker } from '../../engine';
  import { hex } from '../../../core/format';

  interface Props {
    doc: Doc;
    onGoto: (a: number, opts?: { select?: number }) => void;
  }
  let { doc, onGoto }: Props = $props();

  let minLen = $state(5);
  let filter = $state('');
  let all = $state.raw<FoundString[] | null>(null);
  let loadedFor = '';

  $effect(() => {
    const key = `${doc.id}:${minLen}`;
    if (key === loadedFor) return;
    loadedFor = key;
    all = null;
    void stringsInWorker(doc.id, minLen).then((s) => {
      if (loadedFor === key) all = s;
    });
  });

  const LIMIT = 1500;
  const shown = $derived.by(() => {
    if (!all) return [];
    const f = filter.trim().toLowerCase();
    const out: FoundString[] = [];
    for (const s of all) {
      if (!f || s.text.toLowerCase().includes(f)) {
        out.push(s);
        if (out.length >= LIMIT) break;
      }
    }
    return out;
  });
  const total = $derived(all ? (filter ? all.filter((s) => s.text.toLowerCase().includes(filter.trim().toLowerCase())).length : all.length) : 0);
</script>

<div class="panel">
  <div class="controls">
    <input class="input" placeholder="Filter strings…" bind:value={filter} aria-label="Filter strings" />
    <label class="min" title="Minimum length">
      ≥ <input class="input mono" type="number" min="3" max="64" bind:value={minLen} aria-label="Minimum string length" />
    </label>
  </div>
  {#if !all}
    <p class="hint">Scanning…</p>
  {:else}
    <p class="hint">{total.toLocaleString()} string{total === 1 ? '' : 's'}{total > LIMIT ? ` · showing first ${LIMIT}` : ''}</p>
    <ul class="list">
      {#each shown as s (s.address)}
        <li>
          <button onclick={() => onGoto(s.address, { select: s.text.length })} title={s.text}>
            <span class="a mono">{hex(s.address)}</span>
            <span class="t mono">{s.text}</span>
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .panel {
    padding: 10px 10px 20px;
  }
  .controls {
    display: flex;
    gap: 6px;
  }
  .controls .input {
    flex: 1;
    min-width: 0;
  }
  .min {
    display: flex;
    align-items: center;
    gap: 4px;
    color: var(--text-faint);
    font-size: 12px;
  }
  .min .input {
    width: 54px;
    flex: none;
  }
  .hint {
    margin: 8px 4px;
    font-size: 12px;
    color: var(--text-faint);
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
  .a {
    flex: none;
    color: var(--text-faint);
  }
  .t {
    color: var(--b-ascii);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
