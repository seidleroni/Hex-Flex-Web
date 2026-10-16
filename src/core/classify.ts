/**
 * Region classification for Compare: separates the few real edits from the noise
 * a code insertion creates (moved content and address fix-ups).
 *
 *   moved    region is mostly A's bytes at a constant shift (code/data moved)
 *   fixup    a single word whose value changed by a delta that recurs across the
 *            diff (or equals a detected shift) — pointers/branches re-linked
 *   text     a printable string changed
 *   padding  only one side has bytes here, and they are fill (0xFF / 0x00)
 *   added / removed   only one side has (real) bytes here
 *   edit     anything else — the changes worth reading
 */
import type { MemoryImage } from './image';
import type { Region } from './diff';
import { detectShift, explainRegion } from './explain';
import { computeBlocks } from './analyze';
import { findCortexM } from './inspect';

export type Arch = 'cortex-m' | 'generic';

/**
 * Architecture used for re-link detection. Thumb-2 branch decoding and Cortex-M address
 * ranges are only meaningful for Cortex-M code — elsewhere (e.g. AVR, whose branch opcodes
 * look like the first half of a Thumb BL) they would produce coincidental "fix-ups".
 * Cortex-M is assumed when either image shows a Cortex-M vector table or boot header
 * (see findCortexM).
 */
export function detectArch(A: MemoryImage, B: MemoryImage): Arch {
  for (const img of [A, B]) if (findCortexM(img, computeBlocks(img).slice(0, 16))) return 'cortex-m';
  return 'generic';
}

/** One line for UIs and reports: what re-link detection did for this architecture. */
export function archNote(arch: Arch): string {
  return arch === 'cortex-m'
    ? 'Re-link detection: Cortex-M (Thumb-2) — branches and pointers that changed only because code moved are grouped as fix-ups.'
    : 'Re-link detection off: no Cortex-M vector table found, so changed branches and pointers are shown as edits.';
}

export const REGION_CLASSES = ['edit', 'text', 'added', 'removed', 'moved', 'fixup', 'padding'] as const;
export type RegionClass = (typeof REGION_CLASSES)[number];

export interface RegionInfo {
  cls: RegionClass;
  /** fixup: the changed word was a Thumb-2 BL / B.W branch (delta is between targets). */
  branch?: { kind: 'bl' | 'b.w'; at: number; targetA: number; targetB: number };
  /** moved (or an edit inside moved content): B[x] = A[x − shift] for most x. */
  shift?: number;
  ratio?: number;
  /** Changed bytes that still differ after aligning — real edits inside moved content. */
  residual?: number;
  /** Shift zones [start, end, shift] when parts of the region moved by different amounts. */
  zones?: Array<[number, number, number]>;
  /** fixup: B word − A word (signed). */
  delta?: number;
  /** text */
  a?: string;
  b?: string;
}

export interface ClassifyOptions {
  /** Architecture for re-link detection; default: detectArch(A, B). */
  arch?: Arch;
  /** Stop doing expensive analysis after this many ms; remaining regions are classified cheaply. */
  budgetMs?: number;
  /** Minimum number of regions sharing a word delta for it to count as a fix-up pattern. */
  minDeltaRepeats?: number;
}

/** Smallest region that can be called "moved content". */
const MIN_MOVED = 64;

function wordLE(img: MemoryImage, a: number): number | null {
  const b = img.slice(a, 4);
  if (b.length < 4) return null;
  return (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
}

/**
 * Decode a 32-bit Thumb-2 BL (T1) or B.W (T4) at halfword address h.
 * Target = h + 4 + SignExtend(S:I1:I2:imm10:imm11:0), I1 = ¬(J1 ⊕ S), I2 = ¬(J2 ⊕ S).
 */
export function thumbBranch(img: MemoryImage, h: number): { kind: 'bl' | 'b.w'; target: number } | null {
  const b = img.slice(h, 4);
  if (b.length < 4) return null;
  const hw1 = b[0] | (b[1] << 8);
  const hw2 = b[2] | (b[3] << 8);
  if ((hw1 & 0xf800) !== 0xf000) return null;
  const op = hw2 & 0xd000;
  if (op !== 0xd000 && op !== 0x9000) return null;
  const s = (hw1 >> 10) & 1;
  const i1 = ~(((hw2 >> 13) & 1) ^ s) & 1;
  const i2 = ~(((hw2 >> 11) & 1) ^ s) & 1;
  let imm = (s << 24) | (i1 << 23) | (i2 << 22) | ((hw1 & 0x3ff) << 12) | ((hw2 & 0x7ff) << 1);
  if (s) imm -= 1 << 25;
  return { kind: op === 0xd000 ? 'bl' : 'b.w', target: h + 4 + imm };
}

/** Inside the image's span, or in the Cortex-M SRAM range (variables moved with the code). */
function plausibleAddress(img: MemoryImage, v: number): boolean {
  return (v >= img.start && v < img.end) || (v >= 0x1000_0000 && v < 0x4000_0000);
}

function isFill(img: MemoryImage, s: number, e: number): boolean {
  let v = -1;
  for (const r of img.runs(s, e)) {
    for (const x of r.bytes) {
      if (x !== 0xff && x !== 0x00) return false;
      if (v < 0) v = x;
    }
  }
  return v >= 0;
}

/**
 * Explain every changed byte in [s, e) as part of a re-linked Thumb-2 branch or a changed
 * aligned 32-bit word. Returns the deltas (one per branch/word) or null if some change is
 * neither.
 */
function linkDeltas(
  A: MemoryImage,
  B: MemoryImage,
  s: number,
  e: number,
): { deltas: number[]; strong: boolean[]; branch?: RegionInfo['branch'] } | null {
  const deltas: number[] = [];
  /** Branch targets and address-like words are strong evidence; other words (immediates) weak. */
  const strong: boolean[] = [];
  let branch: RegionInfo['branch'];
  let x = s;
  outer: while (x < e) {
    if (A.get(x) === B.get(x)) {
      x++;
      continue;
    }
    // Branch whose 4 bytes cover x (instruction starts on a halfword boundary).
    // No bitwise ops on addresses: x & ~1 goes negative above 0x80000000.
    const h0 = x - (x % 2);
    for (let h = h0; h >= h0 - 2; h -= 2) {
      const a = thumbBranch(A, h);
      const b = thumbBranch(B, h);
      if (a && b && a.kind === b.kind && a.target !== b.target) {
        deltas.push(b.target - a.target);
        strong.push(true);
        branch ??= { kind: a.kind, at: h, targetA: a.target, targetB: b.target };
        x = h + 4;
        continue outer;
      }
    }
    const base = x - (x % 4);
    const wa = wordLE(A, base);
    const wb = wordLE(B, base);
    if (wa === null || wb === null) return null;
    deltas.push((wb - wa) | 0);
    strong.push(plausibleAddress(A, wa) && plausibleAddress(B, wb));
    x = base + 4;
  }
  return deltas.length ? { deltas, strong, branch } : null;
}

export function classifyRegions(A: MemoryImage, B: MemoryImage, regions: readonly Region[], opts: ClassifyOptions = {}): RegionInfo[] {
  const budget = opts.budgetMs ?? 1500;
  const minRepeats = opts.minDeltaRepeats ?? 3;
  const arm = (opts.arch ?? detectArch(A, B)) === 'cortex-m';
  const t0 = performance.now();
  const out: RegionInfo[] = new Array(regions.length);
  /** Regions whose every change is a pointer/branch delta: region index → deltas. */
  const pending = new Map<number, { deltas: number[]; strong: boolean[] }>();
  const movedIdx: number[] = [];

  for (let i = 0; i < regions.length; i++) {
    const r = regions[i];
    const len = r.end - r.start;
    // Added/removed when that is (almost) all the region is: a byte or two modified at the
    // edge of a 200-byte removal should not turn the whole region into an "edit".
    const changedTotal = r.modified + r.added + r.removed;
    const onlyAdded = r.added >= 0.9 * changedTotal && !r.removed;
    const onlyRemoved = r.removed >= 0.9 * changedTotal && !r.added;
    if (onlyAdded || onlyRemoved) {
      const side = onlyAdded ? B : A;
      out[i] = { cls: !r.modified && isFill(side, r.start, r.end) ? 'padding' : onlyAdded ? 'added' : 'removed' };
      continue;
    }
    const slow = performance.now() - t0 > budget;
    if (!slow) {
      const ex = explainRegion(A, B, r);
      if (ex.kind === 'string') {
        out[i] = { cls: 'text', a: ex.a, b: ex.b };
        continue;
      }
      // Short regions in repetitive code match themselves at the code's period; only a
      // region of at least MIN_MOVED bytes is evidence of moved content.
      if (ex.kind === 'shift' && len >= MIN_MOVED) {
        // Decided after the fix-up deltas are known (see below).
        out[i] = { cls: 'moved', shift: ex.shift, ratio: ex.ratio };
        movedIdx.push(i);
        continue;
      }
    }
    // Modified-only region where every change is a re-linked Thumb-2 branch or a changed
    // aligned word (pointer / literal-pool entry): a fix-up candidate.
    if (arm && r.modified && !r.added && !r.removed && len <= 2048) {
      const parts = linkDeltas(A, B, r.start, r.end);
      if (parts) {
        out[i] = { cls: 'edit', delta: parts.deltas[0], branch: parts.deltas.length === 1 ? parts.branch : undefined };
        pending.set(i, parts);
        continue;
      }
    }
    out[i] = { cls: 'edit' };
  }

  // Fix-up deltas: shifts seen in moved regions, plus deltas that recur.
  const shifts = new Set<number>();
  for (const info of out) if (info.shift !== undefined) shifts.add(info.shift);
  const counts = new Map<number, number>();
  // Each region votes once per distinct delta: an edited table of N entries that all changed
  // by the same amount is one region, not N independent re-links.
  for (const p of pending.values()) for (const d of new Set(p.deltas)) counts.set(d, (counts.get(d) ?? 0) + 1);
  // Code/data moves by even amounts; tiny deltas (+1, +2) are far more likely counters or versions.
  // Pointer/branch deltas need minRepeats occurrences; other word deltas (instruction immediates
  // rippling from a struct or stack-frame change) need more evidence.
  const common = (d: number, strong: boolean) =>
    d % 2 === 0 &&
    Math.abs(d) >= 4 &&
    Math.abs(d) <= 0x10_0000 &&
    (shifts.has(d) || (counts.get(d) ?? 0) >= (strong ? minRepeats : minRepeats + 2));
  for (const [i, p] of pending) if (p.deltas.every((d, k) => common(d, p.strong[k]))) out[i].cls = 'fixup';

  // Moved content can still contain real edits (an inserted function, an edited table). Bytes
  // that differ after aligning by the shift — minus calls/pointers re-linked by a common delta —
  // are the residual; a significant residual makes the region an edit rather than noise.
  for (const i of movedIdx) {
    const r = regions[i];
    const info = out[i];
    const { residual, zones } = piecewiseResidual(A, B, r.start, r.end, info.shift!, arm ? (d, strong) => common(d, strong) : undefined);
    info.residual = residual;
    if (zones.length > 1) info.zones = zones;
    // Only fully explained content is noise: any byte that still differs keeps the region
    // visible as an edit (the aligned bytes are still shown muted).
    if (residual > 0) info.cls = 'edit';
  }
  return out;
}

/**
 * Bytes of B in [s, e) that differ from A at x − shift (or have no counterpart in A).
 * With `isRelink`, a mismatch that is part of a Thumb-2 branch or a 32-bit value whose
 * change is an accepted re-link delta is not counted (calls inside moved code to
 * functions that moved by a different amount).
 */
export function residualAfterShift(
  A: MemoryImage,
  B: MemoryImage,
  s: number,
  e: number,
  shift: number,
  isRelink?: (delta: number, strong: boolean) => boolean,
): number {
  const CH = 4096;
  const ba = new Uint8Array(CH);
  const ma = new Uint8Array(CH);
  const bb = new Uint8Array(CH);
  const mb = new Uint8Array(CH);
  let n = 0;
  let skipTo = -Infinity;
  for (let x0 = s; x0 < e; x0 += CH) {
    const len = Math.min(CH, e - x0);
    B.read(x0, len, bb, mb);
    A.read(x0 - shift, len, ba, ma);
    for (let k = 0; k < len; k++) {
      if (!mb[k] || (ma[k] && ba[k] === bb[k])) continue;
      const x = x0 + k;
      if (x < skipTo) continue;
      if (isRelink && ma[k]) {
        const h0 = x - (x % 2);
        let explained = false;
        for (let h = h0; h >= h0 - 2 && !explained; h -= 2) {
          // Same call in both builds; its callee moved by delta = targetB - targetA.
          const ta = thumbBranch(A, h - shift);
          const tb = thumbBranch(B, h);
          if (ta && tb && ta.kind === tb.kind && isRelink(tb.target - ta.target, true)) {
            explained = true;
            skipTo = h + 4;
          }
        }
        if (!explained) {
          const base = x - (x % 4);
          const wa = wordLE(A, base - shift);
          const wb = wordLE(B, base);
          if (wa !== null && wb !== null && isRelink((wb - wa) | 0, plausibleAddress(A, wa) && plausibleAddress(B, wb))) {
            explained = true;
            skipTo = base + 4;
          }
        }
        if (explained) continue;
      }
      n++;
    }
  }
  return n;
}

/**
 * Residual over [s, e) allowing several shift zones: code inserted at two places moves the
 * content after each by a different amount. Each 1 KiB chunk that the main shift does not
 * explain gets its own shift if one explains it well.
 */
export function piecewiseResidual(
  A: MemoryImage,
  B: MemoryImage,
  s: number,
  e: number,
  shift: number,
  isRelink?: (delta: number, strong: boolean) => boolean,
): { residual: number; zones: Array<[number, number, number]> } {
  const CHUNK = 1024;
  let total = 0;
  const zones: Array<[number, number, number]> = [];
  for (let c = s; c < e; c += CHUNK) {
    const ce = Math.min(e, c + CHUNK);
    let r = residualAfterShift(A, B, c, ce, shift, isRelink);
    let used = shift;
    if (r > 8 && ce - c >= 64) {
      const local = detectShift(A, B, c, ce, { minRatio: 0.85, samples: 96 });
      if (local && local.shift !== shift) {
        const r2 = residualAfterShift(A, B, c, ce, local.shift, isRelink);
        if (r2 < r) {
          r = r2;
          used = local.shift;
        }
      }
    }
    total += r;
    const last = zones[zones.length - 1];
    if (last && last[2] === used) last[1] = ce;
    else zones.push([c, ce, used]);
  }
  return { residual: total, zones };
}

/** Per-class counts. */
export function classCounts(infos: readonly RegionInfo[]): Record<RegionClass, number> {
  const c = Object.fromEntries(REGION_CLASSES.map((k) => [k, 0])) as Record<RegionClass, number>;
  for (const i of infos) c[i.cls]++;
  return c;
}

/**
 * For the grid: is the modified byte at x part of moved content (B[x] = A[x − shift])?
 * Cheap enough to call per visible cell.
 */
export function isMovedByte(A: MemoryImage, B: MemoryImage, x: number, info: RegionInfo | undefined): boolean {
  if (!info || info.shift === undefined) return false;
  let shift = info.shift;
  if (info.zones) for (const [zs, ze, zsh] of info.zones) if (x >= zs && x < ze) shift = zsh;
  const b = B.get(x);
  return b >= 0 && A.get(x - shift) === b;
}

export { detectShift };
