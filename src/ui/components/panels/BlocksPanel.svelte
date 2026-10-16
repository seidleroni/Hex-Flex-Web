<script lang="ts">
  import type { Doc } from '../../doc';
  import { addr, hex, size } from '../../../core/format';
  import { Crc, CRC_SPECS } from '../../../core/checksum';
  import { decodeVectorTable } from '../../../core/inspect';
  import SectorMap from '../SectorMap.svelte';

  interface Props {
    doc: Doc;
    activeBlock: number;
    onGoto: (a: number) => void;
    onSelectBlock: (i: number) => void;
  }
  let { doc, activeBlock, onGoto, onSelectBlock }: Props = $props();

  // Per-block CRC-32 over defined bytes in address order (cheap: a few ms per MB).
  const crcs = $derived(
    doc.blocks.map((b) => {
      const c = new Crc(CRC_SPECS[0]);
      for (const r of doc.image.runs(b.start, b.end)) c.update(r.bytes);
      return c.digest();
    }),
  );
  // A Cortex-M vector table at the start of a block usually marks a bootloader or application image.
  const vectors = $derived(doc.blocks.map((b) => {
    const v = decodeVectorTable(doc.image, b.start);
    return v && v.plausible ? v : null;
  }));
  const samePayload = $derived(
    doc.payload.length === doc.blocks.length && doc.payload.every((p, i) => p.start === doc.blocks[i].start && p.end === doc.blocks[i].end),
  );
</script>

<div class="panel">
  <SectorMap images={[doc.image]} onJump={onGoto} />
  <div class="section-title" style="margin-top:14px">Blocks</div>
  <p class="hint">Blocks are contiguous data, merged across holes under 1 KiB. Click to jump, double-click to select.</p>
  <ol class="list">
    {#each doc.blocks as b, i (b.start)}
      {@const span = b.end - b.start}
      <li>
        <button class="blk" class:active={i === activeBlock} onclick={() => onGoto(b.start)} ondblclick={() => onSelectBlock(i)}>
          <div class="row1">
            <span class="idx">{i + 1}</span>
            <span class="mono rng">{addr(b.start)} – {addr(b.end - 1)}</span>
          </div>
          <div class="row2">
            <span class="sz">{size(b.defined)}</span>
            {#if b.defined < span}<span class="holes">{b.runs} runs · {size(span - b.defined)} in holes</span>{/if}
            <span class="crc mono" title="CRC-32 of the block's defined bytes">{hex(crcs[i])}</span>
          </div>
          <div class="fill" style="--f:{(b.defined / span) * 100}%"></div>
        </button>
        {#if vectors[i]}
          {@const v = vectors[i]}
          <div class="vt" data-testid="vector-table">
            <span class="vt-k">Cortex-M vectors</span>
            <span>SP <span class="mono">{hex(v.initialSp)}</span></span>
            <button class="lnk mono" onclick={() => onGoto(v.reset - (v.reset % 2))} title="Jump to the reset handler">Reset {hex(v.reset)}</button>
          </div>
        {/if}
      </li>
    {/each}
  </ol>

  {#if !samePayload && doc.payload.length}
    <div class="section-title">Payload regions <span class="dim">(ignoring 0xFF fill)</span></div>
    <ol class="list">
      {#each doc.payload.slice(0, 200) as p, i (p.start)}
        <li>
          <button class="blk small" onclick={() => onGoto(p.start)}>
            <div class="row1">
              <span class="idx">{i + 1}</span>
              <span class="mono rng">{addr(p.start)} – {addr(p.end - 1)}</span>
              <span class="sz">{size(p.defined)}</span>
            </div>
          </button>
        </li>
      {/each}
    </ol>
    {#if doc.payload.length > 200}<p class="hint">… and {doc.payload.length - 200} more</p>{/if}
  {/if}
</div>

<style>
  .panel {
    padding: 10px 10px 20px;
  }
  .hint {
    margin: 2px 4px 10px;
    font-size: 12px;
    color: var(--text-faint);
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .blk {
    position: relative;
    width: 100%;
    padding: 9px 10px 11px;
    border-radius: 8px;
    border: 1px solid var(--line);
    background: var(--panel-2);
    text-align: left;
    overflow: hidden;
    transition: border-color 0.15s, background 0.15s;
  }
  .blk:hover {
    border-color: var(--line-strong);
  }
  .blk.active {
    border-color: var(--accent);
    background: var(--accent-soft);
  }
  .blk.small {
    padding: 6px 10px;
  }
  .row1,
  .row2 {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .row2 {
    margin-top: 4px;
    font-size: 12px;
    color: var(--text-dim);
  }
  .idx {
    display: inline-grid;
    place-items: center;
    width: 20px;
    height: 20px;
    border-radius: 5px;
    background: var(--panel-3);
    font-size: 11px;
    font-weight: 700;
    color: var(--text-dim);
  }
  .rng {
    font-size: 12.5px;
  }
  .sz {
    font-weight: 600;
    color: var(--text);
  }
  .small .sz {
    margin-left: auto;
    font-size: 12px;
  }
  .holes {
    color: var(--text-faint);
  }
  .crc {
    margin-left: auto;
    color: var(--text-faint);
    font-size: 11.5px;
  }
  .fill {
    position: absolute;
    left: 0;
    bottom: 0;
    height: 3px;
    width: var(--f);
    background: var(--accent);
    opacity: 0.7;
  }
  .section-title {
    margin: 18px 4px 8px;
  }
  .vt {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 10px;
    margin: -2px 6px 2px;
    padding: 5px 8px;
    border-radius: 0 0 7px 7px;
    background: var(--panel-3);
    font-size: 11.5px;
    color: var(--text-dim);
  }
  .vt-k {
    font-weight: 650;
    color: var(--accent-2);
  }
  .lnk {
    border: none;
    background: none;
    padding: 0;
    color: var(--accent);
    font-size: 11.5px;
  }
  .dim {
    text-transform: none;
    letter-spacing: 0;
    font-weight: 500;
  }
</style>
