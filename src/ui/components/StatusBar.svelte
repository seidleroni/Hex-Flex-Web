<script lang="ts">
  import type { MemoryImage } from '../../core/image';
  import type { Selection } from '../grid/engine';
  import type { Block } from '../../core/analyze';
  import { addr, hex, int, size } from '../../core/format';

  interface Props {
    image: MemoryImage;
    /** Compare mode: the other image (B); values shown as A → B. */
    other?: MemoryImage | null;
    cursor: number;
    sel: Selection | null;
    hover: number | null;
    blocks: Block[];
    activeBlock: number;
    parseMs?: number;
    fileSize?: number;
    extra?: string;
  }
  let { image, other = null, cursor, sel, hover, blocks, activeBlock, parseMs, fileSize, extra }: Props = $props();

  const at = $derived(hover ?? cursor);
  function val(img: MemoryImage, a: number): string {
    const v = img.get(a);
    return v < 0 ? '··' : hex(v, 2);
  }
  const range = $derived(sel ? [Math.min(sel.anchor, sel.head), Math.max(sel.anchor, sel.head)] : null);
</script>

<div
  class="status mono"
  role="status"
  aria-live="polite"
  data-testid="status"
  data-cursor={cursor}
  data-cursor-value={cursor >= 0 ? image.get(cursor) : -1}
  data-sel={range ? `${range[0]}-${range[1]}` : ''}
>
  {#if at >= 0}
    <span class="item" data-testid="status-addr"><span class="k">{hover !== null ? 'hover' : 'cursor'}</span> {addr(at)}</span>
    <span class="item" data-testid="status-value">
      <span class="k">value</span>
      {#if other}{val(image, at)} → {val(other, at)}{:else}{val(image, at)}{#if image.get(at) >= 0}<span class="dim"> · {image.get(at)} · '{image.get(at) >= 0x20 && image.get(at) < 0x7f ? String.fromCharCode(image.get(at)) : '·'}'</span>{/if}{/if}
    </span>
  {/if}
  {#if range}
    <span class="item sel" data-testid="status-sel"><span class="k">selection</span> {int(range[1] - range[0] + 1)} B · {hex(range[0])}–{hex(range[1])}</span>
  {/if}
  {#if blocks.length && activeBlock >= 0}
    <span class="item"><span class="k">block</span> {activeBlock + 1}/{blocks.length}</span>
  {/if}
  <span class="spacer"></span>
  {#if extra}<span class="item">{extra}</span>{/if}
  {#if fileSize !== undefined}<span class="item dim">{size(fileSize)}</span>{/if}
  {#if parseMs !== undefined}<span class="item dim">parsed in {parseMs < 10 ? parseMs.toFixed(1) : parseMs.toFixed(0)} ms</span>{/if}
  <span class="item dim build" title="Build {__BUILD_NUMBER__} · {__COMMIT__}">
    {__BUILD_NUMBER__ === 'dev' ? 'dev' : `#${__BUILD_NUMBER__}`} · {__COMMIT__.slice(0, 7)}
  </span>
</div>

<style>
  .status {
    display: flex;
    align-items: center;
    gap: 16px;
    height: 26px;
    padding: 0 12px;
    border-top: 1px solid var(--line);
    background: var(--panel);
    font-size: 11.5px;
    color: var(--text-dim);
    white-space: nowrap;
    overflow: hidden;
  }
  .k {
    font-family: var(--font-ui);
    font-size: 10.5px;
    color: var(--text-faint);
    margin-right: 3px;
  }
  .sel {
    color: var(--accent);
  }
  .dim {
    color: var(--text-faint);
  }
  .spacer {
    flex: 1;
  }
  @media (max-width: 700px) {
    .build,
    .item.dim {
      display: none;
    }
  }
</style>
