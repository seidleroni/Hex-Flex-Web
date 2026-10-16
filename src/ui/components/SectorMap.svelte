<script lang="ts">
  /**
   * Defrag-style flash map: one cell per sector, in address order, grouped by bank.
   * View mode shades cells by how much of the sector is programmed; Compare mode
   * marks the sectors that must be reprogrammed.
   */
  import { FLASH_LAYOUTS, sectorChanges, sectorUsage, sectorsOf, suggestLayout, type FlashLayout } from '../../core/flash';
  import type { MemoryImage } from '../../core/image';
  import { hex, int, size } from '../../core/format';
  import { app } from '../state.svelte';

  interface Props {
    /** View: the image. Compare: A (usage is shown for A ∪ B). */
    images: MemoryImage[];
    /** Compare: change spans. */
    spans?: { starts: ArrayLike<number>; ends: ArrayLike<number>; length: number } | null;
    onJump: (address: number) => void;
  }
  let { images, spans = null, onJump }: Props = $props();

  const layout = $derived<FlashLayout | null>(
    app.flashLayout === 'none' ? null : app.flashLayout === 'auto' ? suggestLayout(images[0]) : (FLASH_LAYOUTS.find((l) => l.id === app.flashLayout) ?? null),
  );
  const sectors = $derived(layout ? sectorsOf(layout) : []);
  const usage = $derived(sectors.length ? images.map((im) => sectorUsage(im, sectors)) : []);
  const changes = $derived(spans && sectors.length ? sectorChanges(spans, sectors) : null);

  const cells = $derived(
    sectors.map((s, i) => {
      const used = Math.max(...usage.map((u) => u.usage[i].programmed));
      const defined = Math.max(...usage.map((u) => u.usage[i].defined));
      const span = s.end - s.start;
      const changed = changes ? changes.changed[i] : 0;
      return { s, used, defined, fill: used / span, changed, span };
    }),
  );
  const usedCount = $derived(cells.filter((c) => c.defined > 0).length);
  const changedCells = $derived(cells.filter((c) => c.changed > 0));
  const reprogramBytes = $derived(changedCells.reduce((t, c) => t + c.span, 0));
  const outside = $derived(usage.length ? Math.max(...usage.map((u) => u.outside)) : 0);
  const banks = $derived(layout ? layout.banks.map((b) => ({ name: b.name, cells: cells.filter((c) => c.s.bank === b.name) })) : []);
  const tiny = $derived(sectors.length > 64);

  function tip(c: (typeof cells)[number]): string {
    const head = `${c.s.bank} sector ${c.s.index} · 0x${hex(c.s.start)}–0x${hex(c.s.end - 1)} · ${size(c.span)}`;
    const use = c.defined ? `${size(c.defined)} defined, ${size(c.used)} programmed (non-FF)` : 'empty';
    return spans ? `${head}\n${use}\n${c.changed ? `${int(c.changed)} bytes change → must be reprogrammed` : 'unchanged'}` : `${head}\n${use}`;
  }
</script>

<div class="flash">
  <div class="head">
    <span class="section-title">Flash sectors · STM32</span>
  </div>
  <select
      title={layout?.note ? `Sector layout from the reference manual (${layout.note})` : 'Flash sector layout'}
      value={app.flashLayout}
      onchange={(e) => app.setFlashLayout((e.currentTarget as HTMLSelectElement).value)}
      aria-label="Flash layout"
    >
      <option value="auto">Auto{app.flashLayout === 'auto' && layout ? ` (${layout.name})` : ''}</option>
      {#each FLASH_LAYOUTS as l (l.id)}<option value={l.id}>{l.name}</option>{/each}
      <option value="none">None</option>
    </select>

  {#if !layout}
    <p class="hint">{app.flashLayout === 'none' ? 'No flash layout selected.' : 'No preset matches this image. Pick one above.'}</p>
  {:else}
    <p class="summary" data-testid="flash-summary">
      {#if spans}
        {#if changedCells.length}
          <b>{changedCells.length} of {sectors.length}</b> sectors change · {size(reprogramBytes)} to erase and reprogram
        {:else}
          No sector changes.
        {/if}
      {:else}
        <b>{usedCount} of {sectors.length}</b> sectors hold data
      {/if}
      {#if outside}<span class="warn"> · {size(outside)} outside this flash map</span>{/if}
    </p>
    {#each banks as b (b.name)}
      {#if banks.length > 1}<div class="bank">{b.name}</div>{/if}
      <div class="cells" class:tiny>
        {#each b.cells as c (c.s.start)}
          <button
            class="cell"
            class:empty={!c.defined}
            class:changed={spans && c.changed > 0}
            class:same={spans && !c.changed && c.defined > 0}
            style="--f:{Math.max(c.defined ? 0.12 : 0, c.fill)}"
            title={tip(c)}
            onclick={() => onJump(c.s.start)}
            aria-label={tip(c)}
          >
            {#if !tiny}<span class="n">{c.s.index}</span><span class="sz">{size(c.span).replace('.00 ', ' ')}</span>{/if}
          </button>
        {/each}
      </div>
    {/each}
  {/if}
</div>

<style>
  .flash {
    padding: 2px 0 6px;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 6px;
  }
  select {
    width: 100%;
    margin-bottom: 8px;
    height: 26px;
    border-radius: 5px;
    border: 1px solid var(--line-strong);
    background: var(--bg);
    font-size: 11.5px;
  }
  .summary {
    margin: 0 0 8px;
    font-size: 12px;
    color: var(--text-dim);
  }
  .warn {
    color: var(--warn);
  }
  .hint {
    margin: 6px 0 0;
    font-size: 11.5px;
    color: var(--text-faint);
  }
  .bank {
    margin: 8px 0 4px;
    font-size: 10.5px;
    font-weight: 650;
    color: var(--text-faint);
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }
  .cells {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(40px, 1fr));
    gap: 3px;
  }
  .cells.tiny {
    grid-template-columns: repeat(auto-fill, minmax(9px, 1fr));
    gap: 2px;
  }
  .cell {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    height: 34px;
    padding: 0;
    border: 1px solid var(--line);
    border-radius: 5px;
    overflow: hidden;
    background: linear-gradient(to top, color-mix(in srgb, var(--accent) 55%, transparent) calc(var(--f) * 100%), var(--panel-2) 0);
    font-size: 10px;
    line-height: 1.2;
  }
  .tiny .cell {
    height: 9px;
    border-radius: 2px;
  }
  .cell.empty {
    background: var(--panel-2);
    border-style: dashed;
  }
  .cell.same {
    background: linear-gradient(to top, color-mix(in srgb, var(--text-faint) 45%, transparent) calc(var(--f) * 100%), var(--panel-2) 0);
  }
  .cell.changed {
    background: var(--d-mod-bg);
    border-color: var(--d-mod);
  }
  .cell:hover {
    border-color: var(--text-faint);
  }
  .n {
    font-weight: 700;
    color: var(--text);
  }
  .sz {
    color: var(--text-dim);
    font-size: 9px;
  }
  .changed .n {
    color: var(--d-mod);
  }
</style>
