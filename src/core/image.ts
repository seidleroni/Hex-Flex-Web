/**
 * MemoryImage: the parsed content of a firmware file.
 *
 * Storage is a sorted list of *extents*. An extent is a contiguous allocation
 * [start, start + bytes.length) whose first and last bytes are defined. Small
 * holes (≤ EXTENT_MERGE_GAP bytes) live inside an extent as cleared mask bytes;
 * larger holes separate extents. This keeps the extent count tiny for real
 * firmware (a handful) and bounded even for pathological "16 on / 16 off" files,
 * while fully-defined extents (the common case) carry no mask at all.
 *
 * Addresses are plain JS numbers (exact up to 2^53). Nothing in core uses 32-bit
 * bitwise operators on addresses — that is how the legacy React parser produced
 * negative addresses above 0x80000000.
 */

/** Holes up to this many bytes are stored inside an extent rather than splitting it. */
export const EXTENT_MERGE_GAP = 256;

export interface Extent {
  readonly start: number;
  readonly bytes: Uint8Array;
  /** 1 = defined, 0 = hole. null when every byte is defined. */
  readonly mask: Uint8Array | null;
  /** Number of defined bytes. */
  readonly defined: number;
}

/** A maximal contiguous range of defined bytes. */
export interface Run {
  readonly start: number;
  readonly bytes: Uint8Array;
}

export class MemoryImage {
  readonly extents: readonly Extent[];
  /** Number of defined bytes. */
  readonly size: number;

  constructor(extents: readonly Extent[]) {
    this.extents = extents;
    let size = 0;
    for (const e of extents) size += e.defined;
    this.size = size;
  }

  static readonly empty = new MemoryImage([]);

  get isEmpty(): boolean {
    return this.extents.length === 0;
  }

  /** Lowest defined address, or 0 when empty. */
  get start(): number {
    return this.extents.length ? this.extents[0].start : 0;
  }

  /** One past the highest defined address, or 0 when empty. */
  get end(): number {
    if (!this.extents.length) return 0;
    const last = this.extents[this.extents.length - 1];
    return last.start + last.bytes.length;
  }

  /** Index of the extent whose span contains addr (defined or hole), or -1. */
  extentIndexAt(addr: number): number {
    const xs = this.extents;
    let lo = 0;
    let hi = xs.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const x = xs[mid];
      if (addr < x.start) hi = mid - 1;
      else if (addr >= x.start + x.bytes.length) lo = mid + 1;
      else return mid;
    }
    return -1;
  }

  /** Index of the first extent whose end is > addr. extents.length if none. */
  extentIndexAtOrAfter(addr: number): number {
    const xs = this.extents;
    let lo = 0;
    let hi = xs.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const x = xs[mid];
      if (x.start + x.bytes.length <= addr) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** Byte value at addr, or -1 if undefined. */
  get(addr: number): number {
    const i = this.extentIndexAt(addr);
    if (i < 0) return -1;
    const x = this.extents[i];
    const off = addr - x.start;
    if (x.mask && !x.mask[off]) return -1;
    return x.bytes[off];
  }

  has(addr: number): boolean {
    return this.get(addr) >= 0;
  }

  /**
   * Copy [addr, addr + len) into out (from outOffset). mask[k] is set to 1 for
   * defined bytes and 0 for undefined ones (whose out value is 0).
   */
  read(addr: number, len: number, out: Uint8Array, mask: Uint8Array, outOffset = 0): void {
    out.fill(0, outOffset, outOffset + len);
    mask.fill(0, outOffset, outOffset + len);
    const end = addr + len;
    for (let i = this.extentIndexAtOrAfter(addr); i < this.extents.length; i++) {
      const x = this.extents[i];
      if (x.start >= end) break;
      const s = Math.max(addr, x.start);
      const e = Math.min(end, x.start + x.bytes.length);
      const o = outOffset + (s - addr);
      out.set(x.bytes.subarray(s - x.start, e - x.start), o);
      if (x.mask) mask.set(x.mask.subarray(s - x.start, e - x.start), o);
      else mask.fill(1, o, o + (e - s));
    }
  }

  /** Contiguous defined bytes starting at addr (up to maxLen); empty if addr is undefined. */
  slice(addr: number, maxLen: number): Uint8Array {
    const i = this.extentIndexAt(addr);
    if (i < 0) return new Uint8Array(0);
    const x = this.extents[i];
    const off = addr - x.start;
    let end = Math.min(x.bytes.length, off + maxLen);
    if (x.mask) {
      if (!x.mask[off]) return new Uint8Array(0);
      for (let k = off; k < end; k++) {
        if (!x.mask[k]) {
          end = k;
          break;
        }
      }
    }
    return x.bytes.subarray(off, end);
  }

  /** Maximal defined runs intersecting [start, end), clipped to it, in address order. */
  *runs(start = -Infinity, end = Infinity): Generator<Run> {
    for (let i = start === -Infinity ? 0 : this.extentIndexAtOrAfter(start); i < this.extents.length; i++) {
      const x = this.extents[i];
      if (x.start >= end) break;
      const s = Math.max(start, x.start) - x.start;
      const e = Math.min(end, x.start + x.bytes.length) - x.start;
      const m = x.mask;
      if (!m) {
        yield { start: x.start + s, bytes: x.bytes.subarray(s, e) };
        continue;
      }
      let k = s;
      while (k < e) {
        while (k < e && !m[k]) k++;
        if (k >= e) break;
        const rs = k;
        while (k < e && m[k]) k++;
        yield { start: x.start + rs, bytes: x.bytes.subarray(rs, k) };
      }
    }
  }

  /** Number of maximal defined runs. */
  get runCount(): number {
    let n = 0;
    for (const x of this.extents) {
      if (!x.mask) {
        n++;
        continue;
      }
      const m = x.mask;
      for (let k = 0; k < m.length; k++) if (m[k] && (k === 0 || !m[k - 1])) n++;
    }
    return n;
  }

  /** Defined bytes in address order (holes skipped). */
  concat(): Uint8Array {
    const out = new Uint8Array(this.size);
    let o = 0;
    for (const r of this.runs()) {
      out.set(r.bytes, o);
      o += r.bytes.length;
    }
    return out;
  }
}

/** One overlap found while building an image. */
export interface OverlapInfo {
  start: number;
  /** Exclusive. */
  end: number;
  /** Bytes that had been written before (<= end - start). */
  count: number;
  /** True if any overwritten byte had a different value. */
  differs: boolean;
}

/** Index of the first run whose start is > x. */
function upperBound(arr: readonly Pending[], x: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid].start <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

interface Pending {
  start: number;
  bytes: Uint8Array;
  seq: number;
}

/**
 * Accumulates writes (in file order) into a MemoryImage. Sequential writes —
 * the overwhelmingly common case — append to a growable buffer with no
 * per-record allocation. Out-of-order writes start new pending runs; finalize()
 * sorts them, paints overlapping groups in write order (later writes win) and
 * packs the result into extents.
 */
export class ImageBuilder {
  private pending: Pending[] = [];
  private buf = new Uint8Array(1 << 16);
  private bufStart = 0;
  private bufLen = 0;
  private seq = 0;
  /** Highest end address written so far: writes at/after it cannot overlap. */
  private maxEnd = -Infinity;
  /**
   * Coverage index: sorted, disjoint, non-touching [covS[i], covE[i]) - the union of
   * everything written. Answers "does this write overlap?" with a binary search, so files
   * with many out-of-order records stay fast (a naive scan of all runs is quadratic).
   */
  private covS: number[] = [];
  private covE: number[] = [];
  /** Closed pending runs sorted by start, with prefix maxima of their ends. */
  private sorted: Pending[] = [];
  private prefixMaxEnd: number[] = [];

  /** Write bytes at addr. Returns overlap info if this write overlaps earlier data. */
  write(addr: number, data: Uint8Array): OverlapInfo | null {
    const len = data.length;
    if (len === 0) return null;
    const end = addr + len;

    const overlap = addr < this.maxEnd ? this.checkOverlap(addr, end, data) : null;

    if (this.bufLen > 0 && addr === this.bufStart + this.bufLen) {
      this.append(data);
    } else {
      this.closeCurrent();
      this.bufStart = addr;
      this.append(data);
    }
    this.addCoverage(addr, end);
    if (end > this.maxEnd) this.maxEnd = end;
    return overlap;
  }

  private append(data: Uint8Array): void {
    const need = this.bufLen + data.length;
    if (need > this.buf.length) {
      let cap = this.buf.length * 2;
      while (cap < need) cap *= 2;
      const nb = new Uint8Array(cap);
      nb.set(this.buf.subarray(0, this.bufLen));
      this.buf = nb;
    }
    this.buf.set(data, this.bufLen);
    this.bufLen = need;
  }

  private closeCurrent(): void {
    if (this.bufLen === 0) return;
    const p: Pending = { start: this.bufStart, bytes: this.buf.slice(0, this.bufLen), seq: this.seq++ };
    this.pending.push(p);
    this.bufLen = 0;
    // Insert into the sorted list (usually at the end) and refresh prefix maxima from there.
    const arr = this.sorted;
    let i = arr.length;
    if (i && arr[i - 1].start > p.start) i = upperBound(arr, p.start);
    arr.splice(i, 0, p);
    const pm = this.prefixMaxEnd;
    pm.splice(i, 0, 0);
    for (let k = i; k < arr.length; k++) {
      const e = arr[k].start + arr[k].bytes.length;
      pm[k] = k ? Math.max(pm[k - 1], e) : e;
    }
  }

  private addCoverage(s: number, e: number): void {
    const S = this.covS;
    const E = this.covE;
    const n = S.length;
    if (n && s >= S[n - 1]) {
      if (s <= E[n - 1]) {
        if (e > E[n - 1]) E[n - 1] = e;
      } else {
        S.push(s);
        E.push(e);
      }
      return;
    }
    // First interval that ends at/after s (touching intervals merge too).
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (E[mid] < s) lo = mid + 1;
      else hi = mid;
    }
    let j = lo;
    let ns = s;
    let ne = e;
    while (j < n && S[j] <= e) {
      if (S[j] < ns) ns = S[j];
      if (E[j] > ne) ne = E[j];
      j++;
    }
    S.splice(lo, j - lo, ns);
    E.splice(lo, j - lo, ne);
  }

  private checkOverlap(start: number, end: number, data: Uint8Array): OverlapInfo | null {
    // 1. Exact overlapped byte count and extent, from the coverage index.
    const S = this.covS;
    const E = this.covE;
    let lo = 0;
    let hi = S.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (E[mid] <= start) lo = mid + 1;
      else hi = mid;
    }
    let count = 0;
    let oStart = Infinity;
    let oEnd = -Infinity;
    for (let i = lo; i < S.length && S[i] < end; i++) {
      const s = Math.max(start, S[i]);
      const e = Math.min(end, E[i]);
      if (s < e) {
        count += e - s;
        if (s < oStart) oStart = s;
        if (e > oEnd) oEnd = e;
      }
    }
    if (!count) return null;

    // 2. Did any overwritten byte change value? Only real overlaps get here.
    let differs = false;
    const visit = (pStart: number, bytes: Uint8Array) => {
      const s = Math.max(oStart, pStart);
      const e = Math.min(oEnd, pStart + bytes.length);
      for (let a = s; a < e; a++) {
        if (bytes[a - pStart] !== data[a - start]) {
          differs = true;
          return;
        }
      }
    };
    if (this.bufLen > 0) visit(this.bufStart, this.buf.subarray(0, this.bufLen));
    const arr = this.sorted;
    const pm = this.prefixMaxEnd;
    // Runs starting before oEnd, walking back while an earlier run can still reach oStart.
    for (let i = upperBound(arr, oEnd - 1) - 1; i >= 0 && !differs && pm[i] > oStart; i--) visit(arr[i].start, arr[i].bytes);
    return { start: oStart, end: oEnd, count, differs };
  }

  finalize(mergeGap = EXTENT_MERGE_GAP): MemoryImage {
    this.closeCurrent();
    const pending = this.pending;
    this.pending = [];
    this.sorted = [];
    this.prefixMaxEnd = [];
    this.covS = [];
    this.covE = [];
    this.maxEnd = -Infinity;
    if (pending.length === 0) return MemoryImage.empty;
    pending.sort((a, b) => a.start - b.start || a.seq - b.seq);

    // 1. Resolve overlaps/adjacency into disjoint, non-touching runs.
    const runs: Run[] = [];
    let i = 0;
    while (i < pending.length) {
      let groupEnd = pending[i].start + pending[i].bytes.length;
      let j = i + 1;
      let overlapping = false;
      while (j < pending.length && pending[j].start <= groupEnd) {
        if (pending[j].start < groupEnd) overlapping = true;
        groupEnd = Math.max(groupEnd, pending[j].start + pending[j].bytes.length);
        j++;
      }
      const groupStart = pending[i].start;
      if (j === i + 1) {
        runs.push({ start: groupStart, bytes: pending[i].bytes });
      } else {
        const out = new Uint8Array(groupEnd - groupStart);
        const group = pending.slice(i, j);
        if (overlapping) group.sort((a, b) => a.seq - b.seq);
        for (const p of group) out.set(p.bytes, p.start - groupStart);
        runs.push({ start: groupStart, bytes: out });
      }
      i = j;
    }
    return new MemoryImage(packExtents(runs, mergeGap));
  }
}

/** Pack sorted, disjoint, non-touching runs into extents, merging holes ≤ mergeGap. */
export function packExtents(runs: readonly Run[], mergeGap = EXTENT_MERGE_GAP): Extent[] {
  const extents: Extent[] = [];
  let i = 0;
  while (i < runs.length) {
    let j = i + 1;
    let end = runs[i].start + runs[i].bytes.length;
    while (j < runs.length && runs[j].start - end <= mergeGap) {
      end = runs[j].start + runs[j].bytes.length;
      j++;
    }
    if (j === i + 1) {
      extents.push({ start: runs[i].start, bytes: runs[i].bytes, mask: null, defined: runs[i].bytes.length });
    } else {
      const start = runs[i].start;
      const bytes = new Uint8Array(end - start);
      const mask = new Uint8Array(end - start);
      let defined = 0;
      for (let k = i; k < j; k++) {
        const r = runs[k];
        bytes.set(r.bytes, r.start - start);
        mask.fill(1, r.start - start, r.start - start + r.bytes.length);
        defined += r.bytes.length;
      }
      extents.push({ start, bytes, mask, defined });
    }
    i = j;
  }
  return extents;
}

/** Build an image directly from (addr, bytes) chunks written in order. Test/helper convenience. */
export function imageFrom(chunks: Iterable<readonly [number, ArrayLike<number>]>, mergeGap?: number): MemoryImage {
  const b = new ImageBuilder();
  for (const [addr, bytes] of chunks) b.write(addr, Uint8Array.from(bytes));
  return b.finalize(mergeGap);
}
