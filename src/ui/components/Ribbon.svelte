<script lang="ts">
  /**
   * Address ribbon: every block laid out left→right, widths proportional to size
   * (with a minimum), large gaps compressed to a fixed-width break. Shows where the
   * data lives in the address space and where the grid viewport currently is.
   */
  import { onMount } from 'svelte';
  import type { Block } from '../../core/analyze';
  import type { MemoryImage } from '../../core/image';
  import type { SpanList } from '../../core/diff';
  import { hex, size as fmtSize } from '../../core/format';
  import { bucketStats, contentColor, diffColor, readPalette, type ColorMode } from '../profile';

  interface Props {
    blocks: Block[];
    images: MemoryImage[];
    spans?: Pick<SpanList, 'kindsIn'> | null;
    mode?: ColorMode;
    viewStart: number;
    viewEnd: number;
    onJump: (address: number) => void;
    theme?: string;
  }
  let { blocks, images, spans = null, mode = 'class', viewStart, viewEnd, onJump, theme = '' }: Props = $props();

  const GAP_W = 22;
  const BAR_H = 22;
  const MIN_W = 8;

  let wrap: HTMLDivElement;
  let canvas: HTMLCanvasElement;
  let w = $state(0);
  let hover: { x: number; addr: number; block: number } | null = $state(null);
  let segs = $state.raw<Array<{ x: number; w: number; b: Block }>>([]);
  let base: ImageData | null = null;

  onMount(() => {
    const ro = new ResizeObserver(() => (w = wrap.clientWidth));
    ro.observe(wrap);
    return () => ro.disconnect();
  });

  function layoutSegs(width: number): Array<{ x: number; w: number; b: Block }> {
    const n = blocks.length;
    if (!n) return [];
    const avail = Math.max(n * MIN_W, width - GAP_W * (n - 1));
    const total = blocks.reduce((t, b) => t + (b.end - b.start), 0);
    // Two passes: give small blocks the minimum, share the rest proportionally.
    let fixed = 0;
    let flexTotal = 0;
    const raw = blocks.map((b) => ((b.end - b.start) / total) * avail);
    raw.forEach((v, i) => (v < MIN_W ? (fixed += MIN_W) : (flexTotal += blocks[i].end - blocks[i].start)));
    const flexAvail = Math.max(0, avail - fixed);
    let x = 0;
    return blocks.map((b, i) => {
      const bw = raw[i] < MIN_W ? MIN_W : ((b.end - b.start) / flexTotal) * flexAvail;
      const s = { x, w: bw, b };
      x += bw + GAP_W;
      return s;
    });
  }

  let job = 0;
  $effect(() => {
    void theme;
    void mode;
    void spans;
    void images;
    const s = layoutSegs(w);
    segs = s;
    const id = ++job;
    // After the grid's first paint (see Minimap).
    requestAnimationFrame(() =>
      setTimeout(() => {
        if (id !== job) return;
        base = computeBase(s);
        draw();
      }, 0),
    );
  });
  $effect(() => {
    void viewStart;
    void viewEnd;
    void hover;
    draw();
  });

  function computeBase(segs: Array<{ x: number; w: number; b: Block }>): ImageData | null {
    if (!canvas || w <= 0 || !segs.length) return null;
    const dpr = window.devicePixelRatio || 1;
    const pw = Math.round(w * dpr);
    const ph = Math.round(BAR_H * dpr);
    canvas.width = pw;
    canvas.height = ph;
    const ctx = canvas.getContext('2d')!;
    const img = ctx.createImageData(pw, ph);
    const pal = readPalette(canvas);
    for (let px = 0; px < pw; px++) {
      const x = px / dpr;
      const seg = segs.find((s) => x >= s.x && x < s.x + s.w);
      let c: [number, number, number];
      if (!seg) c = [0, 0, 0];
      else {
        const span = seg.b.end - seg.b.start;
        const a0 = seg.b.start + Math.floor(((x - seg.x) / seg.w) * span);
        const a1 = Math.max(a0 + 1, seg.b.start + Math.floor(((x + 1 / dpr - seg.x) / seg.w) * span));
        if (spans) c = diffColor(spans.kindsIn(a0, a1), true, pal);
        else c = contentColor(bucketStats(images[0], a0, a1), a1 - a0, pal, mode);
      }
      for (let y = 0; y < ph; y++) {
        const o = (y * pw + px) * 4;
        img.data[o] = c[0];
        img.data[o + 1] = c[1];
        img.data[o + 2] = c[2];
        img.data[o + 3] = seg ? 255 : 0;
      }
    }
    return img;
  }

  function addrToX(a: number): number | null {
    for (const s of segs) {
      if (a >= s.b.start && a <= s.b.end) return s.x + ((a - s.b.start) / (s.b.end - s.b.start)) * s.w;
      if (a < s.b.start) return s.x;
    }
    const last = segs[segs.length - 1];
    return last ? last.x + last.w : null;
  }

  function draw(): void {
    if (!canvas || !base) return;
    const ctx = canvas.getContext('2d')!;
    const dpr = window.devicePixelRatio || 1;
    ctx.putImageData(base, 0, 0);
    // Gap breaks
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.strokeStyle = getComputedStyle(canvas).getPropertyValue('--text-faint') || '#666';
    ctx.lineWidth = 1;
    for (let i = 0; i < segs.length - 1; i++) {
      const gx = segs[i].x + segs[i].w + GAP_W / 2;
      ctx.beginPath();
      ctx.moveTo(gx - 3, BAR_H - 4);
      ctx.lineTo(gx - 1, 4);
      ctx.moveTo(gx + 1, BAR_H - 4);
      ctx.lineTo(gx + 3, 4);
      ctx.stroke();
    }
    // Viewport
    const x0 = addrToX(viewStart);
    const x1 = addrToX(viewEnd);
    if (x0 !== null && x1 !== null) {
      const vw = Math.max(3, x1 - x0);
      ctx.fillStyle = 'rgba(255,255,255,0.16)';
      ctx.fillRect(x0, 0, vw, BAR_H);
      ctx.strokeStyle = 'rgba(255,255,255,0.9)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x0 + 0.75, 0.75, vw - 1.5, BAR_H - 1.5);
    }
    if (hover) {
      ctx.fillStyle = 'rgba(255,255,255,0.8)';
      ctx.fillRect(hover.x, 0, 1, BAR_H);
    }
    ctx.restore();
  }

  function locate(clientX: number): { x: number; addr: number; block: number } | null {
    const r = canvas.getBoundingClientRect();
    const x = clientX - r.left;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (x >= s.x && x < s.x + s.w) {
        const addr = s.b.start + Math.floor(((x - s.x) / s.w) * (s.b.end - s.b.start));
        return { x, addr: Math.min(addr, s.b.end - 1), block: i };
      }
    }
    return null;
  }

  let dragging = false;
  function down(e: PointerEvent): void {
    const l = locate(e.clientX);
    if (!l) return;
    dragging = true;
    canvas.setPointerCapture(e.pointerId);
    onJump(l.addr);
  }
  function move(e: PointerEvent): void {
    hover = locate(e.clientX);
    if (dragging && hover) onJump(hover.addr);
  }
  function up(): void {
    dragging = false;
  }
</script>

<div class="ribbon" bind:this={wrap}>
  <canvas
    bind:this={canvas}
    style="height:{BAR_H}px"
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointerleave={() => (hover = null)}
    aria-label="Address space overview"
  ></canvas>
  <div class="labels">
    {#each segs as s, i (i)}
      {#if s.w > 64 || i === 0}
        <span class="lbl mono" style="left:{s.x}px">0x{hex(s.b.start)}</span>
      {/if}
    {/each}
    {#if hover}
      <span class="tip mono" style="left:{Math.min(hover.x, w - 190)}px">
        0x{hex(hover.addr)} · block {hover.block + 1} · {fmtSize(segs[hover.block].b.defined)}
      </span>
    {/if}
  </div>
</div>

<style>
  .ribbon {
    position: relative;
    width: 100%;
    user-select: none;
  }
  canvas {
    display: block;
    width: 100%;
    border-radius: 4px;
    cursor: crosshair;
    touch-action: none;
  }
  .labels {
    position: relative;
    height: 15px;
  }
  .lbl {
    position: absolute;
    top: 2px;
    font-size: 10px;
    color: var(--text-faint);
    white-space: nowrap;
  }
  .tip {
    position: absolute;
    top: 1px;
    z-index: 2;
    font-size: 10.5px;
    padding: 0 6px;
    border-radius: 4px;
    background: var(--panel-3);
    color: var(--text);
    white-space: nowrap;
    box-shadow: var(--shadow-sm);
  }
</style>
