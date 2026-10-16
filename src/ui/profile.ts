/**
 * Content profiles for the minimap and the address ribbon: summarise an address
 * range into a colour. Work per bucket is capped by sampling, so the cost of a
 * full redraw is bounded regardless of image size.
 */
import type { MemoryImage } from '../core/image';
import { ADDED, MODIFIED, REMOVED } from '../core/diff';

export interface BucketStats {
  defined: number;
  ff: number;
  zero: number;
  ascii: number;
  other: number;
  /** Shannon entropy estimate, bits/byte (0..8). */
  entropy: number;
}

const SAMPLE_CAP = 2048;
const hist = new Uint16Array(256);

/** Summarise defined bytes in [start, end). */
export function bucketStats(image: MemoryImage, start: number, end: number): BucketStats {
  let defined = 0;
  for (const r of image.runs(start, end)) defined += r.bytes.length;
  const st: BucketStats = { defined, ff: 0, zero: 0, ascii: 0, other: 0, entropy: 0 };
  if (!defined) return st;
  const stride = Math.max(1, Math.floor(defined / SAMPLE_CAP));
  hist.fill(0);
  let n = 0;
  let skip = 0;
  for (const r of image.runs(start, end)) {
    const b = r.bytes;
    for (let i = skip; i < b.length; i += stride) {
      const v = b[i];
      hist[v]++;
      n++;
      if (v === 0xff) st.ff++;
      else if (v === 0) st.zero++;
      else if (v >= 0x20 && v < 0x7f) st.ascii++;
      else st.other++;
    }
    skip = (skip + stride - (b.length % stride)) % stride;
  }
  // Scale class counts back to the full population.
  const k = defined / n;
  st.ff *= k;
  st.zero *= k;
  st.ascii *= k;
  st.other *= k;
  let e = 0;
  for (let v = 0; v < 256; v++) {
    const c = hist[v];
    if (c) {
      const p = c / n;
      e -= p * Math.log2(p);
    }
  }
  // Small samples underestimate entropy; normalise against the max achievable for n samples.
  st.entropy = n >= 256 ? e : (e / Math.log2(Math.max(2, n))) * 8;
  return st;
}

export interface Palette {
  empty: [number, number, number];
  ff: [number, number, number];
  zero: [number, number, number];
  ascii: [number, number, number];
  other: [number, number, number];
  gap: [number, number, number];
  mod: [number, number, number];
  add: [number, number, number];
  rem: [number, number, number];
  same: [number, number, number];
  move: [number, number, number];
}

export function readPalette(el: Element): Palette {
  const cs = getComputedStyle(el);
  const get = (name: string, fallback: string) => parseColor(cs.getPropertyValue(name).trim() || fallback);
  const dark = cs.colorScheme.includes('dark') || cs.getPropertyValue('color-scheme').includes('dark');
  return {
    empty: get('--bg-grid', '#0c1017'),
    ff: dark ? [52, 61, 78] : [205, 211, 222],
    zero: dark ? [70, 80, 100] : [160, 168, 182],
    // Light theme: text colours are dark for contrast; the overview needs lighter tints.
    ascii: dark ? get('--b-ascii', '#f6c177') : [232, 168, 92],
    other: dark ? get('--accent', '#22d3ee') : [86, 182, 206],
    gap: dark ? [24, 29, 40] : [232, 235, 241],
    mod: get('--d-mod', '#f2b33d'),
    add: get('--d-add', '#2fc490'),
    rem: get('--d-rem', '#f0627a'),
    same: dark ? [44, 56, 74] : [200, 207, 219],
    move: dark ? [92, 84, 150] : [176, 168, 226],
  };
}

function parseColor(s: string): [number, number, number] {
  const m = s.match(/^#([0-9a-f]{6})$/i);
  if (m) {
    const v = parseInt(m[1], 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }
  const r = s.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (r) return [+r[1], +r[2], +r[3]];
  return [128, 128, 128];
}

export type ColorMode = 'class' | 'entropy';

/** Viridis-like ramp for entropy 0..8. */
const RAMP: Array<[number, number, number]> = [
  [36, 22, 74],
  [52, 72, 140],
  [36, 132, 150],
  [42, 176, 127],
  [148, 210, 70],
  [253, 231, 37],
];

export function entropyColor(e: number): [number, number, number] {
  const t = Math.max(0, Math.min(1, e / 8)) * (RAMP.length - 1);
  const i = Math.min(RAMP.length - 2, Math.floor(t));
  const f = t - i;
  const a = RAMP[i];
  const b = RAMP[i + 1];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

/** Colour for a content bucket. `span` is the number of addresses the bucket covers (for fill ratio). */
export function contentColor(st: BucketStats, span: number, pal: Palette, mode: ColorMode): [number, number, number] {
  if (!st.defined) return pal.empty;
  let c: [number, number, number];
  if (mode === 'entropy') {
    // Erased/zero fill reads as low entropy anyway; make pure fill read as "fill".
    if (st.ff + st.zero >= st.defined * 0.98) c = st.ff >= st.zero ? pal.ff : pal.zero;
    else c = entropyColor(st.entropy);
  } else {
    const w = st.defined;
    c = [0, 1, 2].map((i) => (st.ff * pal.ff[i] + st.zero * pal.zero[i] + st.ascii * pal.ascii[i] + st.other * pal.other[i]) / w) as [number, number, number];
    // Texture: dim low-entropy content (tables, repetitive code) and brighten high-entropy content.
    const k = 0.55 + 0.45 * Math.min(1, st.entropy / 7.5);
    c = c.map((v, i) => pal.empty[i] + (v - pal.empty[i]) * k) as [number, number, number];
  }
  // Partially defined buckets fade towards empty.
  const fill = Math.min(1, st.defined / Math.max(1, span));
  const a = 0.35 + 0.65 * fill;
  return [0, 1, 2].map((i) => pal.empty[i] + (c[i] - pal.empty[i]) * a) as [number, number, number];
}

/**
 * Colour for a diff bucket given a bitmask of change kinds present (1 << kind).
 * Bit 4 = moved/fix-up (muted), bit 5 = padding-only.
 */
export function diffColor(kinds: number, anyData: boolean, pal: Palette): [number, number, number] {
  if (kinds & (1 << MODIFIED)) return pal.mod;
  if (kinds & (1 << ADDED)) return pal.add;
  if (kinds & (1 << REMOVED)) return pal.rem;
  if (kinds & (1 << 4)) return pal.move;
  if (kinds & (1 << 5)) return pal.ff;
  return anyData ? pal.same : pal.empty;
}
