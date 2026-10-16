<script lang="ts">
  /**
   * Vertical overview of the whole layout (row space, so it lines up with the grid).
   * Doubles as the scrollbar: click or drag anywhere to scroll.
   */
  import { onMount, untrack } from 'svelte';
  import type { Layout } from '../../core/layout';
  import { BAND_GAP } from '../../core/layout';
  import type { MemoryImage } from '../../core/image';
  import type { SpanList } from '../../core/diff';
  import { bucketStats, contentColor, diffColor, readPalette, type ColorMode } from '../profile';

  interface Props {
    layout: Layout | null;
    images: MemoryImage[];
    /** Compare: change spans to colour by. */
    spans?: Pick<SpanList, 'kindsIn'> | null;
    mode?: ColorMode;
    firstRow: number;
    visibleRows: number;
    onScrollTo: (row: number) => void;
    theme?: string;
  }
  let { layout, images, spans = null, mode = 'class', firstRow, visibleRows, onScrollTo, theme = '' }: Props = $props();

  let wrap: HTMLDivElement;
  let canvas: HTMLCanvasElement;
  let w = $state(0);
  let h = $state(0);
  let base: ImageData | null = null;
  let dragOffset = 0;
  let dragging = $state(false);

  onMount(() => {
    const ro = new ResizeObserver(() => {
      w = wrap.clientWidth;
      h = wrap.clientHeight;
    });
    ro.observe(wrap);
    return () => ro.disconnect();
  });

  // Recompute the base picture when inputs change.
  // The overview is computed after the grid's first paint so bytes appear first.
  let job = 0;
  $effect(() => {
    void theme;
    const args = [layout, images, spans, mode, w, h] as const;
    const id = ++job;
    const run = () => {
      if (id !== job) return;
      base = computeBase(...args);
      untrack(() => draw(firstRow, visibleRows));
    };
    requestAnimationFrame(() => setTimeout(run, 0));
  });

  $effect(() => {
    draw(firstRow, visibleRows);
  });

  function computeBase(L: Layout | null, imgs: MemoryImage[], sp: typeof spans, m: ColorMode, cw: number, ch: number): ImageData | null {
    if (!canvas || !L || cw <= 0 || ch <= 0) return null;
    const dpr = window.devicePixelRatio || 1;
    const pw = Math.round(cw * dpr);
    const ph = Math.round(ch * dpr);
    canvas.width = pw;
    canvas.height = ph;
    const ctx = canvas.getContext('2d')!;
    const img = ctx.createImageData(pw, ph);
    const pal = readPalette(canvas);
    const total = L.totalRows;
    const bpr = L.bytesPerRow;
    const rowsPerPx = total / ph;
    for (let y = 0; y < ph; y++) {
      const r0 = Math.floor(y * rowsPerPx);
      const r1 = Math.max(r0 + 1, Math.floor((y + 1) * rowsPerPx));
      // Walk bands overlapping [r0, r1)
      let c: [number, number, number] = pal.empty;
      let span = 0;
      let kinds = 0;
      let agg = { defined: 0, ff: 0, zero: 0, ascii: 0, other: 0, entropy: 0 };
      let gapOnly = true;
      for (let bi = L.bandIndexAtRow(r0); bi < L.bands.length; bi++) {
        const b = L.bands[bi];
        if (b.row >= r1) break;
        if (b.kind === BAND_GAP) continue;
        gapOnly = false;
        const s = b.start + Math.max(0, r0 - b.row) * bpr;
        const e = b.start + Math.min(b.rows, r1 - b.row) * bpr;
        span += e - s;
        if (sp) {
          kinds |= sp.kindsIn(s, e);
        } else {
          const st = bucketStats(imgs[0], s, e);
          const n = agg.defined + st.defined;
          if (n) agg.entropy = (agg.entropy * agg.defined + st.entropy * st.defined) / n;
          agg = { defined: n, ff: agg.ff + st.ff, zero: agg.zero + st.zero, ascii: agg.ascii + st.ascii, other: agg.other + st.other, entropy: agg.entropy };
        }
      }
      if (gapOnly) c = pal.gap;
      else if (sp) c = diffColor(kinds, span > 0, pal);
      else c = contentColor(agg, span, pal, m);
      for (let x = 0; x < pw; x++) {
        const o = (y * pw + x) * 4;
        img.data[o] = c[0];
        img.data[o + 1] = c[1];
        img.data[o + 2] = c[2];
        img.data[o + 3] = 255;
      }
    }
    return img;
  }

  function draw(first: number, vis: number): void {
    if (!canvas || !base || !layout) return;
    const ctx = canvas.getContext('2d')!;
    ctx.putImageData(base, 0, 0);
    const total = Math.max(1, layout.totalRows);
    const ph = canvas.height;
    const y = (first / total) * ph;
    const hh = Math.max(4 * (window.devicePixelRatio || 1), (vis / total) * ph);
    ctx.fillStyle = 'rgba(255,255,255,0.13)';
    ctx.fillRect(0, y, canvas.width, hh);
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.lineWidth = Math.max(1, window.devicePixelRatio || 1);
    ctx.strokeRect(0.5, y + 0.5, canvas.width - 1, hh - 1);
  }

  function rowAt(clientY: number): number {
    const r = canvas.getBoundingClientRect();
    return ((clientY - r.top) / r.height) * (layout?.totalRows ?? 0);
  }

  function down(e: PointerEvent): void {
    if (!layout) return;
    canvas.setPointerCapture(e.pointerId);
    dragging = true;
    const row = rowAt(e.clientY);
    // Grab the thumb where clicked if inside it, else centre it on the pointer.
    dragOffset = row >= firstRow && row <= firstRow + visibleRows ? row - firstRow : visibleRows / 2;
    onScrollTo(row - dragOffset);
  }
  function move(e: PointerEvent): void {
    if (!dragging) return;
    onScrollTo(rowAt(e.clientY) - dragOffset);
  }
  function up(): void {
    dragging = false;
  }
</script>

<div class="mm" bind:this={wrap} class:dragging title="Overview — click or drag to navigate">
  <canvas bind:this={canvas} onpointerdown={down} onpointermove={move} onpointerup={up} onpointercancel={up} aria-label="Memory overview"></canvas>
</div>

<style>
  .mm {
    position: relative;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: var(--bg-grid);
    cursor: grab;
  }
  .mm.dragging {
    cursor: grabbing;
  }
  canvas {
    display: block;
    width: 100%;
    height: 100%;
    touch-action: none;
  }
</style>
