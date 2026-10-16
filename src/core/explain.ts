/**
 * Explaining change regions: shift detection, string changes, word changes.
 * Turns "812 bytes modified" into "same content shifted by +64 bytes" or
 * "version string v1.0.0 → v1.1.0".
 */
import type { MemoryImage } from './image';
import type { Region } from './diff';

export interface ShiftMatch {
  /** B[x] == A[x - shift] for most x in the region. */
  shift: number;
  /** Fraction of sampled positions that matched (0..1). */
  ratio: number;
}

/**
 * Find a constant shift k (|k| ≤ maxShift, k ≠ 0) such that B[x] = A[x − k] across
 * [start, end). Samples up to `samples` positions; requires ratio ≥ minRatio and a
 * region long enough that a coincidental match is implausible.
 */
export function detectShift(
  A: MemoryImage,
  B: MemoryImage,
  start: number,
  end: number,
  opts: { maxShift?: number; samples?: number; minRatio?: number } = {},
): ShiftMatch | null {
  const maxShift = opts.maxShift ?? 4096;
  const samples = opts.samples ?? 192;
  const minRatio = opts.minRatio ?? 0.9;
  const len = end - start;
  if (len < 12) return null;

  // Sample positions where B is defined.
  const pos: number[] = [];
  const step = Math.max(1, Math.floor(len / samples));
  for (let x = start; x < end && pos.length < samples; x += step) if (B.has(x)) pos.push(x);
  if (pos.length < 8) return null;
  const bv = pos.map((x) => B.get(x));

  // Vote: each distinctive 8-byte B window found in A nearby votes for the shift it implies.
  // Repetitive content (code idioms) matches in many places, but only the true shift
  // collects votes from most anchors.
  const votes = new Map<number, number>();
  const window = 8;
  const anchors = Math.min(pos.length, 40);
  for (let t = 0; t < anchors; t++) {
    const x = pos[Math.floor((t * pos.length) / anchors)];
    const needle = B.slice(x, window);
    if (needle.length < window || isDull(needle)) continue;
    const seen = new Set<number>();
    for (const r of A.runs(Math.max(0, x - maxShift), x + maxShift + window)) {
      const b = r.bytes;
      for (let i = b.indexOf(needle[0]); i !== -1 && i <= b.length - window && seen.size < 512; i = b.indexOf(needle[0], i + 1)) {
        let k = 1;
        while (k < window && b[i + k] === needle[k]) k++;
        if (k === window) {
          const shift = x - (r.start + i);
          if (shift !== 0 && Math.abs(shift) <= maxShift) seen.add(shift);
        }
      }
    }
    for (const s of seen) votes.set(s, (votes.get(s) ?? 0) + 1);
  }
  const candidates = [...votes.entries()]
    .sort((p, q) => q[1] - p[1])
    .slice(0, 16)
    .map(([s]) => s);

  let best: ShiftMatch | null = null;
  for (const k of candidates) {
    let hit = 0;
    for (let i = 0; i < pos.length; i++) if (A.get(pos[i] - k) === bv[i]) hit++;
    const ratio = hit / pos.length;
    if (ratio >= minRatio && (!best || ratio > best.ratio || (ratio === best.ratio && Math.abs(k) < Math.abs(best.shift)))) best = { shift: k, ratio };
  }
  return best;
}

function isDull(b: Uint8Array): boolean {
  // All-same windows (FF/00 fill) match everywhere and prove nothing.
  for (let i = 1; i < b.length; i++) if (b[i] !== b[0]) return false;
  return true;
}

export type Explanation =
  | { kind: 'shift'; shift: number; ratio: number }
  | { kind: 'string'; a: string; b: string; address: number }
  | { kind: 'word'; size: 2 | 4; a: number | null; b: number | null; address: number }
  | { kind: 'fill'; value: number; side: 'a' | 'b' }
  | { kind: 'bytes' };

/** Best human explanation for a region. */
export function explainRegion(A: MemoryImage, B: MemoryImage, r: Region): Explanation {
  const len = r.end - r.start;

  // String change: widen to the enclosing printable runs on both sides.
  const sa = enclosingString(A, r.start, r.end);
  const sb = enclosingString(B, r.start, r.end);
  // ≥ 4 printable characters on both sides; shorter "strings" are usually coincidental binary.
  if (sa && sb && sa.text.length >= 4 && sb.text.length >= 4 && sa.text !== sb.text) {
    return { kind: 'string', a: sa.text, b: sb.text, address: Math.min(sa.start, sb.start) };
  }

  // Small aligned word change.
  if (len <= 4) {
    const base = r.start - (r.start % 4);
    if (r.end <= base + 4) {
      const wa = word(A, base);
      const wb = word(B, base);
      if (wa !== null || wb !== null) return { kind: 'word', size: 4, a: wa, b: wb, address: base };
    }
  }

  // Only one side defined and it is a fill pattern.
  if (r.added && !r.modified && !r.removed) {
    const f = fillValue(B, r.start, r.end);
    if (f !== null) return { kind: 'fill', value: f, side: 'b' };
  }
  if (r.removed && !r.modified && !r.added) {
    const f = fillValue(A, r.start, r.end);
    if (f !== null) return { kind: 'fill', value: f, side: 'a' };
  }

  if (len >= 16) {
    // Regions often mix shift zones (an insertion, then a lengthened string further on),
    // so report the dominant shift when it explains at least half of the region.
    const s = detectShift(A, B, r.start, r.end, { minRatio: 0.5 });
    if (s) return { kind: 'shift', shift: s.shift, ratio: s.ratio };
  }
  return { kind: 'bytes' };
}

function word(img: MemoryImage, a: number): number | null {
  const b = img.slice(a, 4);
  if (b.length < 4) return null;
  return (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
}

function fillValue(img: MemoryImage, s: number, e: number): number | null {
  let v = -1;
  for (const r of img.runs(s, e)) {
    for (const x of r.bytes) {
      if (v < 0) v = x;
      else if (x !== v) return null;
    }
  }
  return v < 0 ? null : v;
}

const printable = (v: number) => v >= 0x20 && v < 0x7f;

function enclosingString(img: MemoryImage, s: number, e: number): { start: number; text: string } | null {
  for (let a = s; a < e; a++) {
    const v = img.get(a);
    if (v < 0 || !printable(v)) {
      // allow a terminating NUL at the end
      if (!(v === 0 && a === e - 1)) return null;
    }
  }
  let lo = s;
  while (lo > s - 256 && printable(img.get(lo - 1))) lo--;
  let hi = e;
  while (hi < e + 256 && printable(img.get(hi))) hi++;
  if (hi <= lo) return null;
  let text = '';
  for (let a = lo; a < hi; a++) {
    const v = img.get(a);
    if (!printable(v)) break;
    text += String.fromCharCode(v);
  }
  return text ? { start: lo, text } : null;
}
