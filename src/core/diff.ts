/**
 * Byte-level comparison of two images.
 *
 * Classes per address present in A ∪ B:
 *   same      both defined and equal
 *   modified  both defined, different
 *   added     only in B
 *   removed   only in A
 *
 * Pad mode (pad = P, e.g. 0xFF for erased flash) treats an undefined byte as P:
 *   only-A with A == P → same     only-A with A != P → removed
 *   only-B with B == P → same     only-B with B != P → added
 * so padded and unpadded builds of the same firmware compare equal, while real
 * content that exists on only one side keeps its added/removed meaning.
 */
import type { MemoryImage } from './image';

export const SAME = 0;
export const MODIFIED = 1;
export const ADDED = 2;
export const REMOVED = 3;
export type ChangeKind = typeof MODIFIED | typeof ADDED | typeof REMOVED;
export type ByteClass = typeof SAME | ChangeKind;

export const KIND_NAMES = ['same', 'modified', 'added', 'removed'] as const;

export interface DiffOptions {
  /** Treat undefined bytes as this value (e.g. 0xFF). null/undefined = strict. */
  pad?: number | null;
  /** Spans separated by ≤ this many addresses join one region. Default 16. */
  regionGap?: number;
}

export interface DiffStats {
  same: number;
  modified: number;
  added: number;
  removed: number;
  /** Addresses defined in A or B. */
  union: number;
}

export interface Region {
  index: number;
  start: number;
  /** Exclusive. */
  end: number;
  modified: number;
  added: number;
  removed: number;
  /** Number of homogeneous spans inside. */
  spans: number;
}

/** Homogeneous change spans in address order, stored in typed arrays. */
export class SpanList {
  starts: Float64Array;
  ends: Float64Array;
  kinds: Uint8Array;
  length = 0;

  constructor(capacity = 256) {
    this.starts = new Float64Array(capacity);
    this.ends = new Float64Array(capacity);
    this.kinds = new Uint8Array(capacity);
  }

  push(start: number, end: number, kind: number): void {
    if (this.length === this.starts.length) {
      const cap = this.length * 2;
      const s = new Float64Array(cap);
      s.set(this.starts);
      const e = new Float64Array(cap);
      e.set(this.ends);
      const k = new Uint8Array(cap);
      k.set(this.kinds);
      this.starts = s;
      this.ends = e;
      this.kinds = k;
    }
    this.starts[this.length] = start;
    this.ends[this.length] = end;
    this.kinds[this.length] = kind;
    this.length++;
  }

  /** Index of the first span with end > addr. */
  firstEndingAfter(addr: number): number {
    let lo = 0;
    let hi = this.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.ends[mid] <= addr) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** Bitmask (1 << kind) of change kinds intersecting [start, end). */
  kindsIn(start: number, end: number): number {
    let m = 0;
    for (let i = this.firstEndingAfter(start); i < this.length && this.starts[i] < end; i++) m |= 1 << this.kinds[i];
    return m;
  }
}

export interface DiffResult {
  stats: DiffStats;
  spans: SpanList;
  regions: Region[];
  pad: number | null;
  regionGap: number;
}

/** Classify one address given (value, defined) for A and B. */
export function classify(a: number, hasA: boolean, b: number, hasB: boolean, pad: number | null): ByteClass | -1 {
  if (hasA && hasB) return a === b ? SAME : MODIFIED;
  if (hasA) return pad !== null && a === pad ? SAME : REMOVED;
  if (hasB) return pad !== null && b === pad ? SAME : ADDED;
  return -1;
}

export function diffImages(A: MemoryImage, B: MemoryImage, opts: DiffOptions = {}): DiffResult {
  const pad = opts.pad ?? null;
  const regionGap = opts.regionGap ?? 16;
  const spans = new SpanList();
  const stats: DiffStats = { same: 0, modified: 0, added: 0, removed: 0, union: 0 };

  let curKind = -1;
  let curStart = 0;
  let curEnd = 0;
  const emit = (addr: number, kind: number) => {
    if (kind === curKind && addr === curEnd) {
      curEnd = addr + 1;
      return;
    }
    if (curKind > 0) spans.push(curStart, curEnd, curKind);
    curKind = kind;
    curStart = addr;
    curEnd = addr + 1;
  };

  // Sweep over elementary intervals of the union of extent spans.
  const xa = A.extents;
  const xb = B.extents;
  let ia = 0;
  let ib = 0;
  let pos = -Infinity;
  const counts = [0, 0, 0, 0];

  while (ia < xa.length || ib < xb.length) {
    const ea = ia < xa.length ? xa[ia] : null;
    const eb = ib < xb.length ? xb[ib] : null;
    const aS = ea ? Math.max(ea.start, pos) : Infinity;
    const bS = eb ? Math.max(eb.start, pos) : Infinity;
    const aE = ea ? ea.start + ea.bytes.length : Infinity;
    const bE = eb ? eb.start + eb.bytes.length : Infinity;
    const lo = Math.min(aS, bS);
    // The interval ends at the next boundary of either extent.
    let hi = Math.min(aE, bE);
    if (aS > lo) hi = Math.min(hi, aS);
    if (bS > lo) hi = Math.min(hi, bS);
    const inA = ea !== null && aS === lo;
    const inB = eb !== null && bS === lo;

    const bytesA = ea?.bytes;
    const bytesB = eb?.bytes;
    const maskA = inA ? ea!.mask : null;
    const maskB = inB ? eb!.mask : null;
    const offA = inA ? ea!.start : 0;
    const offB = inB ? eb!.start : 0;

    if (inA && inB && !maskA && !maskB) {
      // Fast path: both fully defined. Compare runs of equal bytes cheaply.
      for (let p = lo; p < hi; p++) {
        const a = bytesA![p - offA];
        const b = bytesB![p - offB];
        if (a === b) {
          counts[SAME]++;
          if (curKind > 0) {
            spans.push(curStart, curEnd, curKind);
            curKind = -1;
          }
        } else {
          counts[MODIFIED]++;
          emit(p, MODIFIED);
        }
      }
    } else {
      for (let p = lo; p < hi; p++) {
        const hasA = inA && (!maskA || maskA[p - offA] === 1);
        const hasB = inB && (!maskB || maskB[p - offB] === 1);
        if (!hasA && !hasB) continue;
        const k = classify(hasA ? bytesA![p - offA] : 0, hasA, hasB ? bytesB![p - offB] : 0, hasB, pad);
        counts[k]++;
        if (k === SAME) {
          if (curKind > 0) {
            spans.push(curStart, curEnd, curKind);
            curKind = -1;
          }
        } else emit(p, k);
      }
    }

    pos = hi;
    if (ea && hi >= aE) ia++;
    if (eb && hi >= bE) ib++;
  }
  if (curKind > 0) spans.push(curStart, curEnd, curKind);

  stats.same = counts[SAME];
  stats.modified = counts[MODIFIED];
  stats.added = counts[ADDED];
  stats.removed = counts[REMOVED];
  stats.union = counts[0] + counts[1] + counts[2] + counts[3];

  return { stats, spans, regions: buildRegions(spans, regionGap), pad, regionGap };
}

export function buildRegions(spans: SpanList, gap: number): Region[] {
  const regions: Region[] = [];
  let cur: Region | null = null;
  for (let i = 0; i < spans.length; i++) {
    const s = spans.starts[i];
    const e = spans.ends[i];
    const k = spans.kinds[i];
    if (!cur || s - cur.end > gap) {
      if (cur) regions.push(cur);
      cur = { index: regions.length, start: s, end: e, modified: 0, added: 0, removed: 0, spans: 0 };
    }
    cur.end = e;
    cur.spans++;
    if (k === MODIFIED) cur.modified += e - s;
    else if (k === ADDED) cur.added += e - s;
    else cur.removed += e - s;
  }
  if (cur) regions.push(cur);
  return regions;
}

/** Index of the region containing addr, else the next one after it (regions.length if none). */
export function regionAtOrAfter(regions: readonly Region[], addr: number): number {
  let lo = 0;
  let hi = regions.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (regions[mid].end <= addr) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
