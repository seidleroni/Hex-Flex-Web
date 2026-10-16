<script lang="ts">
  import type { Doc } from '../doc';
  import Icon from './Icon.svelte';
  import FilePanel from './panels/FilePanel.svelte';
  import BlocksPanel from './panels/BlocksPanel.svelte';
  import StringsPanel from './panels/StringsPanel.svelte';
  import SearchPanel from './panels/SearchPanel.svelte';
  import ProblemsPanel from './panels/ProblemsPanel.svelte';

  type Tab = 'file' | 'blocks' | 'strings' | 'search' | 'problems';
  interface Props {
    doc: Doc;
    tab: Tab;
    cursor: number;
    activeBlock: number;
    onGoto: (a: number, opts?: { select?: number; flash?: boolean }) => void;
    onSelectBlock: (i: number) => void;
    onSearch: (q: { hex?: string; text?: string; caseFold?: boolean }) => Promise<{ count: number; capped: boolean }>;
    onClearSearch: () => void;
    onStep: (dir: 1 | -1) => void;
    hitCount: number;
    activeHit: number;
    hits: Float64Array;
    hitLen: number;
  }
  let { doc, tab = $bindable(), cursor, activeBlock, onGoto, onSelectBlock, onSearch, onClearSearch, onStep, hitCount, activeHit, hits, hitLen }: Props = $props();

  const problems = $derived(doc.errorCount + doc.warningCount);
  const tabs: Array<{ id: Tab; label: string; icon: 'file' | 'layers' | 'text' | 'search' | 'alert' }> = [
    { id: 'file', label: 'File', icon: 'file' },
    { id: 'blocks', label: 'Blocks', icon: 'layers' },
    { id: 'strings', label: 'Strings', icon: 'text' },
    { id: 'search', label: 'Search', icon: 'search' },
    { id: 'problems', label: 'Problems', icon: 'alert' },
  ];
</script>

<div class="sidebar">
  <div class="tabs" role="tablist">
    {#each tabs as t (t.id)}
      <button role="tab" aria-selected={tab === t.id} class:on={tab === t.id} onclick={() => (tab = t.id)} title={t.label}>
        <Icon name={t.icon} size={15} />
        <span class="lbl">{t.label}</span>
        {#if t.id === 'problems' && problems}<span class="badge" class:err={doc.errorCount > 0}>{problems}</span>{/if}
        {#if t.id === 'blocks'}<span class="count">{doc.blocks.length}</span>{/if}
      </button>
    {/each}
  </div>
  <div class="body">
    {#if tab === 'file'}
      <FilePanel {doc} {onGoto} />
    {:else if tab === 'blocks'}
      <BlocksPanel {doc} {activeBlock} {onGoto} {onSelectBlock} />
    {:else if tab === 'strings'}
      <StringsPanel {doc} {onGoto} />
    {:else if tab === 'search'}
      <SearchPanel {onSearch} {onClearSearch} {onStep} {hitCount} {activeHit} {hits} {hitLen} {cursor} {onGoto} image={doc.image} />
    {:else}
      <ProblemsPanel {doc} {onGoto} />
    {/if}
  </div>
</div>

<style>
  .sidebar {
    display: flex;
    flex-direction: column;
    height: 100%;
  }
  .tabs {
    flex: none;
    display: flex;
    padding: 6px 6px 0;
    gap: 2px;
    border-bottom: 1px solid var(--line);
  }
  .tabs button {
    position: relative;
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    padding: 6px 2px 7px;
    border: none;
    border-radius: 6px 6px 0 0;
    background: transparent;
    color: var(--text-faint);
    font-size: 10.5px;
    font-weight: 600;
  }
  .tabs button:hover {
    color: var(--text-dim);
    background: var(--panel-2);
  }
  .tabs button.on {
    color: var(--text);
  }
  .tabs button.on::after {
    content: '';
    position: absolute;
    left: 20%;
    right: 20%;
    bottom: -1px;
    height: 2px;
    border-radius: 1px;
    background: var(--accent);
  }
  .badge,
  .count {
    position: absolute;
    top: 2px;
    right: 6px;
    min-width: 16px;
    height: 15px;
    padding: 0 4px;
    border-radius: 999px;
    font-size: 9.5px;
    line-height: 15px;
    background: color-mix(in srgb, var(--warn) 22%, transparent);
    color: var(--warn);
  }
  .badge.err {
    background: color-mix(in srgb, var(--err) 22%, transparent);
    color: var(--err);
  }
  .count {
    background: var(--panel-3);
    color: var(--text-dim);
  }
  .body {
    flex: 1;
    min-height: 0;
    overflow: auto;
  }
</style>
