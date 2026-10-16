/**
 * HexGrid engine — an imperative, framework-free virtualised hex view.
 *
 * Scrolling is fully custom: wheel / keyboard / touch / minimap move `scrollY`
 * (pixels over totalRows × rowHeight), so images of any size work without hitting
 * browser element-height limits. A fixed pool of row elements is recycled as a
 * ring (row r lives in slot r mod N): scrolling by k rows rewrites only k rows.
 * Text selection is handled by the engine (cursor + anchor/head addresses).
 */
import type { MemoryImage } from '../../core/image';
import { BAND_GAP, type Layout } from '../../core/layout';
import { ADDED, MODIFIED, REMOVED, classify, regionAtOrAfter, type Region } from '../../core/diff';
import { isMovedByte, type RegionInfo } from '../../core/classify';
import { HEX2, hex, size as fmtSize } from '../../core/format';

export type Column = { kind: 'hex' | 'ascii'; side: number };

export interface GridSource {
  layout: Layout;
  images: MemoryImage[];
  /**
   * Compare mode: colour cells by diff class between images[0] (A) and images[1] (B).
   * With regions + infos, modified bytes in moved/fix-up regions get muted classes.
   */
  diff?: { pad: number | null; regions?: readonly Region[]; infos?: readonly RegionInfo[] } | null;
}

export interface Selection {
  anchor: number;
  head: number;
}

export interface GridCallbacks {
  onScroll?(firstRow: number, visibleRows: number): void;
  onCursor?(address: number, side: number): void;
  onSelection?(sel: Selection | null): void;
  onHover?(address: number | null, side: number): void;
  onCopy?(format: 'hex' | 'text'): void;
  onKey?(e: KeyboardEvent): boolean;
}

export interface GridOptions {
  byteClasses: boolean;
}

const ASCII: string[] = Array.from({ length: 256 }, (_, b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '·'));

interface Slot {
  el: HTMLDivElement;
  addr: HTMLSpanElement;
  gap: HTMLSpanElement;
  /** One container per column, each with bytesPerRow cells. */
  cols: HTMLSpanElement[];
  cells: HTMLElement[][];
  row: number;
  y: number;
}

export class HexGrid {
  readonly root: HTMLDivElement;
  private readonly viewport: HTMLDivElement;
  private readonly header: HTMLDivElement;
  private readonly cb: GridCallbacks;
  private src: GridSource | null = null;
  private columns: Column[] = [
    { kind: 'hex', side: 0 },
    { kind: 'ascii', side: 0 },
  ];
  private opts: GridOptions = { byteClasses: true };

  readonly rowHeight: number;
  private scrollY = 0;
  private viewportH = 0;
  private pool: Slot[] = [];
  private dirtyAll = true;
  private raf = 0;
  private ro: ResizeObserver;

  // Interaction state
  private cursor = -1;
  private cursorSide = 0;
  private sel: Selection | null = null;
  private dragging = false;
  private dragAuto = 0;
  private lastPointerY = 0;
  private hits: Float64Array = new Float64Array(0);
  private hitLen = 0;
  private activeHit = -1;
  private flash = -1;
  private flashTimer = 0;
  private touchY: number | null = null;

  // Scratch buffers per side, and per-row diff classes (0 same, 1 mod, 2 add, 3 rem, 4 moved, 5 fix-up)
  private bufs: Uint8Array[] = [];
  private masks: Uint8Array[] = [];
  private dcls = new Uint8Array(64);

  constructor(host: HTMLElement, cb: GridCallbacks = {}, rowHeight = 22) {
    this.cb = cb;
    this.rowHeight = rowHeight;
    this.root = document.createElement('div');
    this.root.className = 'hg';
    this.root.tabIndex = 0;
    // A custom keyboard widget: cursor/selection are announced through the status bar.
    this.root.setAttribute('role', 'application');
    this.root.setAttribute('aria-roledescription', 'hex grid');
    this.root.setAttribute('aria-label', 'Hex data. Arrow keys move the cursor; Shift extends the selection.');
    this.header = document.createElement('div');
    this.header.className = 'hg-head';
    this.viewport = document.createElement('div');
    this.viewport.className = 'hg-vp';
    this.root.append(this.header, this.viewport);
    host.append(this.root);

    this.ro = new ResizeObserver(() => this.measure());
    this.ro.observe(this.viewport);

    this.viewport.addEventListener('wheel', this.onWheel, { passive: false });
    this.viewport.addEventListener('mousedown', this.onMouseDown);
    this.viewport.addEventListener('mousemove', this.onHoverMove);
    this.viewport.addEventListener('mouseleave', () => this.cb.onHover?.(null, 0));
    this.viewport.addEventListener('touchstart', this.onTouchStart, { passive: true });
    this.viewport.addEventListener('touchmove', this.onTouchMove, { passive: false });
    this.viewport.addEventListener('touchend', () => (this.touchY = null));
    this.root.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('mouseup', this.onMouseUp);
    window.addEventListener('mousemove', this.onDragMove);
  }

  destroy(): void {
    cancelAnimationFrame(this.raf);
    cancelAnimationFrame(this.dragAuto);
    clearTimeout(this.flashTimer);
    this.ro.disconnect();
    window.removeEventListener('mouseup', this.onMouseUp);
    window.removeEventListener('mousemove', this.onDragMove);
    this.root.remove();
  }

  // ─────────────────────────── Public API ───────────────────────────

  setSource(src: GridSource | null, keepPosition = false): void {
    this.src = src;
    if (!keepPosition) {
      this.scrollY = 0;
      this.cursor = -1;
      this.sel = null;
    }
    const sides = src ? src.images.length : 0;
    const bpr = src?.layout.bytesPerRow ?? 16;
    this.bufs = Array.from({ length: sides }, () => new Uint8Array(bpr));
    this.masks = Array.from({ length: sides }, () => new Uint8Array(bpr));
    this.dcls = new Uint8Array(bpr);
    this.clampScroll();
    this.rebuildPool();
  }

  setColumns(cols: Column[]): void {
    this.columns = cols;
    this.rebuildPool();
  }

  setOptions(o: Partial<GridOptions>): void {
    this.opts = { ...this.opts, ...o };
    this.invalidate();
  }

  get totalRows(): number {
    return this.src?.layout.totalRows ?? 0;
  }

  get visibleRows(): number {
    return this.viewportH / this.rowHeight;
  }

  get firstRow(): number {
    return this.scrollY / this.rowHeight;
  }

  get maxScroll(): number {
    return Math.max(0, this.totalRows * this.rowHeight - this.viewportH);
  }

  /** Scroll so that `row` (fractional allowed) is at the top. */
  scrollToRow(row: number): void {
    this.scrollY = row * this.rowHeight;
    this.clampScroll();
    this.requestRender();
  }

  scrollByPixels(dy: number): void {
    this.scrollY += dy;
    this.clampScroll();
    this.requestRender();
  }

  /** Bring an address into view. align 'center' always recentres; 'nearest' only scrolls if needed. */
  reveal(address: number, align: 'center' | 'nearest' | 'top' = 'nearest'): void {
    if (!this.src) return;
    const { row } = this.src.layout.rowOfAddress(address);
    const vis = Math.max(1, Math.floor(this.visibleRows));
    const top = this.firstRow;
    if (align === 'center') this.scrollToRow(row - Math.floor(vis / 2));
    else if (align === 'top') this.scrollToRow(Math.max(0, row - 2));
    else if (row < top + 1) this.scrollToRow(row - 1);
    else if (row > top + vis - 2) this.scrollToRow(row - vis + 2);
  }

  /** Briefly pulse one address (after a jump). */
  flashAddress(address: number): void {
    this.flash = address;
    clearTimeout(this.flashTimer);
    this.flashTimer = window.setTimeout(() => {
      this.flash = -1;
      this.invalidate();
    }, 1600);
    this.invalidate();
  }

  getCursor(): number {
    return this.cursor;
  }

  getSelection(): Selection | null {
    return this.sel;
  }

  setCursor(address: number, opts: { extend?: boolean; reveal?: boolean | 'center'; side?: number } = {}): void {
    if (opts.side !== undefined) this.cursorSide = opts.side;
    if (opts.extend && this.cursor >= 0) {
      this.sel = { anchor: this.sel ? this.sel.anchor : this.cursor, head: address };
    } else {
      this.sel = null;
    }
    this.cursor = address;
    if (opts.reveal) this.reveal(address, opts.reveal === 'center' ? 'center' : 'nearest');
    this.cb.onCursor?.(address, this.cursorSide);
    this.cb.onSelection?.(this.sel);
    this.invalidate();
  }

  setSelection(sel: Selection | null): void {
    this.sel = sel;
    if (sel) {
      this.cursor = sel.head;
      this.cb.onCursor?.(sel.head, this.cursorSide);
    }
    this.cb.onSelection?.(sel);
    this.invalidate();
  }

  setHits(hits: Float64Array, patternLength: number, active = -1): void {
    this.hits = hits;
    this.hitLen = patternLength;
    this.activeHit = active;
    this.invalidate();
  }

  focus(): void {
    this.root.focus({ preventScroll: true });
  }

  invalidate(): void {
    this.dirtyAll = true;
    this.requestRender();
  }

  // ─────────────────────────── Layout / pool ───────────────────────────

  private measure(): void {
    const h = this.viewport.clientHeight;
    if (h === this.viewportH) return;
    this.viewportH = h;
    this.clampScroll();
    this.rebuildPool();
  }

  private clampScroll(): void {
    if (this.scrollY > this.maxScroll) this.scrollY = this.maxScroll;
    if (this.scrollY < 0 || !Number.isFinite(this.scrollY)) this.scrollY = 0;
  }

  private rebuildPool(): void {
    const bpr = this.src?.layout.bytesPerRow ?? 16;
    const n = Math.max(1, Math.ceil(this.viewportH / this.rowHeight) + 2);
    this.viewport.textContent = '';
    this.pool = [];
    for (let i = 0; i < n; i++) {
      const el = document.createElement('div');
      el.className = 'hg-row';
      const addr = document.createElement('span');
      addr.className = 'hg-addr';
      const gap = document.createElement('span');
      gap.className = 'hg-gap';
      el.append(addr, gap);
      const cols: HTMLSpanElement[] = [];
      const cells: HTMLElement[][] = [];
      this.columns.forEach((c, ci) => {
        const col = document.createElement('span');
        col.className = (c.kind === 'hex' ? 'hg-hex' : 'hg-asc') + (ci > 0 && c.side !== this.columns[ci - 1].side ? ' hg-split' : '');
        const cs: HTMLElement[] = [];
        for (let k = 0; k < bpr; k++) {
          const cell = document.createElement('i');
          (cell as CellEl).__col = ci;
          (cell as CellEl).__k = k;
          if (c.kind === 'hex' && k > 0 && k % 8 === 0) cell.classList.add('g8');
          col.append(cell);
          cs.push(cell);
        }
        el.append(col);
        cols.push(col);
        cells.push(cs);
      });
      (el as RowEl).__slot = i;
      this.viewport.append(el);
      this.pool.push({ el, addr, gap, cols, cells, row: -1, y: NaN });
    }
    this.renderHeader(bpr);
    this.invalidate();
  }

  private renderHeader(bpr: number): void {
    const parts: string[] = ['<span class="hg-addr">Address</span>'];
    this.columns.forEach((c, ci) => {
      const split = ci > 0 && c.side !== this.columns[ci - 1].side ? ' hg-split' : '';
      if (c.kind === 'hex') {
        let s = '';
        for (let k = 0; k < bpr; k++) s += `<i${k > 0 && k % 8 === 0 ? ' class="g8"' : ''}>${hex(k, 2)}</i>`;
        parts.push(`<span class="hg-hex${split}">${s}</span>`);
      } else {
        parts.push(`<span class="hg-asc${split}"><i class="hg-asc-title">ASCII</i></span>`);
      }
    });
    this.header.innerHTML = parts.join('');
  }

  // ─────────────────────────── Rendering ───────────────────────────

  requestRender(): void {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.render();
    });
  }

  /** Render synchronously (tests/benchmarks). */
  render(): void {
    const src = this.src;
    const pool = this.pool;
    const n = pool.length;
    const rh = this.rowHeight;
    const total = this.totalRows;
    const first = Math.floor(this.scrollY / rh);
    const frac = this.scrollY - first * rh;
    const all = this.dirtyAll;
    this.dirtyAll = false;

    for (let k = 0; k < n; k++) {
      const row = first + k;
      const slot = pool[((row % n) + n) % n];
      if (!src || row >= total) {
        if (slot.row !== -1) {
          slot.el.style.display = 'none';
          slot.row = -1;
        }
        continue;
      }
      if (slot.row !== row || all) {
        if (slot.row === -1) slot.el.style.display = '';
        this.fillRow(slot, row);
        slot.row = row;
      }
      const y = k * rh - frac;
      if (slot.y !== y) {
        slot.el.style.transform = `translateY(${y}px)`;
        slot.y = y;
      }
    }
    this.cb.onScroll?.(this.scrollY / rh, this.viewportH / rh);
  }

  private fillRow(slot: Slot, row: number): void {
    const src = this.src!;
    const L = src.layout;
    const band = L.bands[L.bandIndexAtRow(row)];
    if (band.kind === BAND_GAP) {
      slot.el.className = 'hg-row is-gap';
      slot.addr.textContent = '';
      const len = band.end - band.start;
      slot.gap.textContent = `${fmtSize(len)} not in file  ·  0x${hex(band.start)} – 0x${hex(band.end - 1)}`;
      slot.gap.title = `${len.toLocaleString()} undefined bytes`;
      return;
    }
    const bpr = L.bytesPerRow;
    const rowAddr = band.start + (row - band.row) * bpr;
    slot.el.className = 'hg-row';
    slot.gap.textContent = '';
    const h = hex(rowAddr, 8);
    // Dim the upper half so the changing low digits stand out.
    slot.addr.innerHTML = `<span class="hi">${h.slice(0, h.length - 4)}</span>${h.slice(-4)}`;

    const imgs = src.images;
    for (let s = 0; s < imgs.length; s++) imgs[s].read(rowAddr, bpr, this.bufs[s], this.masks[s]);

    const selLo = this.sel ? Math.min(this.sel.anchor, this.sel.head) : -1;
    const selHi = this.sel ? Math.max(this.sel.anchor, this.sel.head) : -2;
    const cursor = this.cursor;
    const flash = this.flash;
    const diff = src.diff;
    const classesOn = this.opts.byteClasses;

    // Search hits intersecting this row
    let hitMask = 0;
    let activeMask = 0;
    if (this.hits.length) {
      const hs = this.hits;
      const len = this.hitLen;
      let lo = 0;
      let hi = hs.length;
      const from = rowAddr - len + 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (hs[mid] < from) lo = mid + 1;
        else hi = mid;
      }
      for (let i = lo; i < hs.length && hs[i] < rowAddr + bpr; i++) {
        for (let a = Math.max(hs[i], rowAddr); a < Math.min(hs[i] + len, rowAddr + bpr); a++) {
          hitMask |= 1 << (a - rowAddr);
          if (i === this.activeHit) activeMask |= 1 << (a - rowAddr);
        }
      }
    }

    // Diff classes once per row (not per column).
    const dcls = this.dcls;
    if (diff && imgs.length > 1) {
      const b0 = this.bufs[0];
      const m0 = this.masks[0];
      const b1 = this.bufs[1];
      const m1 = this.masks[1];
      for (let k = 0; k < bpr; k++) {
        const c = classify(b0[k], m0[k] === 1, b1[k], m1[k] === 1, diff.pad);
        dcls[k] = c < 0 ? 0 : c;
      }
      const regions = diff.regions;
      const infos = diff.infos;
      if (regions && infos) {
        for (let ri = regionAtOrAfter(regions, rowAddr); ri < regions.length && regions[ri].start < rowAddr + bpr; ri++) {
          const info = infos[ri];
          if (!info || (info.shift === undefined && info.cls !== 'fixup')) continue;
          const r = regions[ri];
          for (let x = Math.max(r.start, rowAddr); x < Math.min(r.end, rowAddr + bpr); x++) {
            const k = x - rowAddr;
            if (dcls[k] !== MODIFIED) continue;
            if (info.cls === 'fixup') dcls[k] = 5;
            else if (isMovedByte(imgs[0], imgs[1], x, info)) dcls[k] = 4;
          }
        }
      }
    }

    const cols = this.columns;
    for (let ci = 0; ci < cols.length; ci++) {
      const c = cols[ci];
      const side = c.side;
      const buf = this.bufs[side];
      const mask = this.masks[side];
      const cells = slot.cells[ci];
      for (let k = 0; k < bpr; k++) {
        const cell = cells[k];
        const addr = rowAddr + k;
        const defined = mask[k] === 1;
        const v = buf[k];
        let cls = k > 0 && k % 8 === 0 && c.kind === 'hex' ? 'g8 ' : '';
        if (!defined) cls += 'u';
        else if (!classesOn) cls += 'o';
        else cls += v === 0 ? 'z' : v === 0xff ? 'f' : v >= 0x20 && v < 0x7f ? 'p' : 'o';
        if (diff && imgs.length > 1) {
          const d = dcls[k];
          if (d === MODIFIED) cls += ' dm';
          else if (d === ADDED) cls += ' da';
          else if (d === REMOVED) cls += ' dr';
          else if (d === 4) cls += ' dv';
          else if (d === 5) cls += ' dx';
        }
        if (addr >= selLo && addr <= selHi) cls += ' sel';
        if (addr === cursor) cls += side === this.cursorSide ? ' cur' : ' cur2';
        if (hitMask & (1 << k)) cls += activeMask & (1 << k) ? ' hit act' : ' hit';
        if (addr === flash) cls += ' flash';
        if (cell.className !== cls) cell.className = cls;
        const t = c.kind === 'hex' ? (defined ? HEX2[v] : '··') : defined ? ASCII[v] : ' ';
        if (cell.textContent !== t) cell.textContent = t;
      }
    }
  }

  // ─────────────────────────── Input ───────────────────────────

  private onWheel = (e: WheelEvent): void => {
    if (e.ctrlKey) return; // browser zoom
    e.preventDefault();
    let dy = e.deltaY;
    if (e.deltaMode === 1) dy *= this.rowHeight;
    else if (e.deltaMode === 2) dy *= this.viewportH;
    if (e.shiftKey) dy *= 10;
    this.scrollByPixels(dy);
  };

  private onTouchStart = (e: TouchEvent): void => {
    this.touchY = e.touches[0]?.clientY ?? null;
  };

  private onTouchMove = (e: TouchEvent): void => {
    if (this.touchY === null || !e.touches[0]) return;
    e.preventDefault();
    const y = e.touches[0].clientY;
    this.scrollByPixels(this.touchY - y);
    this.touchY = y;
  };

  /** Resolve a DOM target to (address, side). Gap rows and the address column resolve to the row start. */
  private hitTest(target: EventTarget | null): { addr: number; side: number } | null {
    if (!this.src || !(target instanceof HTMLElement)) return null;
    const rowEl = target.closest('.hg-row') as RowEl | null;
    if (!rowEl) return null;
    const slot = this.pool[rowEl.__slot];
    if (!slot || slot.row < 0) return null;
    const rowAddr = this.src.layout.rowAddress(slot.row);
    if (rowAddr < 0) return null;
    const cell = target as CellEl;
    if (cell.__k !== undefined) return { addr: rowAddr + cell.__k, side: this.columns[cell.__col!].side };
    return { addr: rowAddr, side: this.cursorSide };
  }

  private onMouseDown = (e: MouseEvent): void => {
    if (e.button !== 0) return;
    const h = this.hitTest(e.target);
    this.focus();
    if (!h) return;
    e.preventDefault();
    this.cursorSide = h.side;
    if (e.shiftKey && this.cursor >= 0) {
      this.setCursor(h.addr, { extend: true });
    } else {
      this.cursor = h.addr;
      this.sel = null;
      this.cb.onCursor?.(h.addr, h.side);
      this.cb.onSelection?.(null);
      this.invalidate();
    }
    this.dragging = true;
    this.lastPointerY = e.clientY;
    this.autoScrollLoop();
  };

  private onDragMove = (e: MouseEvent): void => {
    if (!this.dragging) return;
    this.lastPointerY = e.clientY;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const h = this.hitTest(el);
    if (h && h.addr !== (this.sel?.head ?? this.cursor)) {
      const anchor = this.sel ? this.sel.anchor : this.cursor;
      this.sel = { anchor, head: h.addr };
      this.cursor = h.addr;
      this.cb.onCursor?.(h.addr, this.cursorSide);
      this.cb.onSelection?.(this.sel);
      this.invalidate();
    }
  };

  private autoScrollLoop = (): void => {
    if (!this.dragging) return;
    const r = this.viewport.getBoundingClientRect();
    const y = this.lastPointerY;
    const edge = 28;
    if (y < r.top + edge) this.scrollByPixels(-Math.min(60, (r.top + edge - y) * 0.6));
    else if (y > r.bottom - edge) this.scrollByPixels(Math.min(60, (y - (r.bottom - edge)) * 0.6));
    this.dragAuto = requestAnimationFrame(this.autoScrollLoop);
  };

  private onMouseUp = (): void => {
    this.dragging = false;
    cancelAnimationFrame(this.dragAuto);
  };

  private onHoverMove = (e: MouseEvent): void => {
    if (this.dragging) return;
    const h = this.hitTest(e.target);
    this.cb.onHover?.(h ? h.addr : null, h ? h.side : 0);
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (this.cb.onKey?.(e)) return;
    if (!this.src || this.totalRows === 0) return;
    const bpr = this.src.layout.bytesPerRow;
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && (e.key === 'c' || e.key === 'C')) {
      this.cb.onCopy?.(e.shiftKey ? 'text' : 'hex');
      e.preventDefault();
      return;
    }
    if (ctrl && (e.key === 'a' || e.key === 'A')) {
      // Select the block under the cursor is handled by the host; default: whole image span.
      return;
    }
    const L = this.src.layout;
    // No cursor yet: start from the top visible data row (rowAddress is -1 for gap rows;
    // the first row of a layout is always data).
    const topRa = L.rowAddress(Math.floor(this.firstRow));
    const cur = this.cursor >= 0 ? this.cursor : topRa >= 0 ? topRa : L.rowAddress(0);
    const page = Math.max(1, Math.floor(this.visibleRows) - 1);
    let next: number | null = null;
    const moveRows = (n: number) => {
      const { row } = L.rowOfAddress(cur);
      let r = Math.max(0, Math.min(this.totalRows - 1, row + n));
      // Skip over gap rows in the direction of travel.
      while (L.rowAddress(r) < 0 && r > 0 && r < this.totalRows - 1) r += n > 0 ? 1 : -1;
      const ra = L.rowAddress(r);
      return ra < 0 ? cur : ra + (cur % bpr);
    };
    switch (e.key) {
      case 'ArrowLeft':
        next = cur - 1;
        break;
      case 'ArrowRight':
        next = cur + 1;
        break;
      case 'ArrowUp':
        next = moveRows(-1);
        break;
      case 'ArrowDown':
        next = moveRows(1);
        break;
      case 'PageUp':
        next = moveRows(-page);
        break;
      case 'PageDown':
        next = moveRows(page);
        break;
      case 'Home':
        next = ctrl ? L.rowAddress(0) : cur - (cur % bpr);
        break;
      case 'End':
        next = ctrl ? L.rowAddress(this.totalRows - 1) + bpr - 1 : cur - (cur % bpr) + bpr - 1;
        break;
      case 'Tab':
        if (this.src.images.length > 1) {
          this.cursorSide = 1 - this.cursorSide;
          this.invalidate();
          this.cb.onCursor?.(cur, this.cursorSide);
          e.preventDefault();
        }
        return;
      case 'Escape':
        if (this.sel) {
          this.setSelection(null);
          e.preventDefault();
        }
        return;
      default:
        return;
    }
    e.preventDefault();
    if (next !== null) {
      // Moving off the edge of a band (into a hole) hops to the adjacent row.
      if (L.rowOfAddress(next).exact === false && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        const { row } = L.rowOfAddress(cur);
        const r2 = e.key === 'ArrowRight' ? row + 2 : row - 2;
        if (L.rowAddress(row + (e.key === 'ArrowRight' ? 1 : -1)) < 0 && r2 >= 0 && r2 < this.totalRows) {
          next = e.key === 'ArrowRight' ? L.rowAddress(r2) : L.rowAddress(r2) + bpr - 1;
        } else {
          next = cur; // at the very start/end of the layout: stay put
        }
      }
      this.setCursor(Math.max(0, next), { extend: e.shiftKey, reveal: true });
    }
  };
}

type CellEl = HTMLElement & { __col?: number; __k?: number };
type RowEl = HTMLDivElement & { __slot: number };
