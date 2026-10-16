/** Derived views of an image: blocks, payload regions, byte statistics. */
import type { MemoryImage } from './image';

/** Holes smaller than this merge neighbouring runs into one block. */
export const DEFAULT_BLOCK_GAP = 1024;

export interface Block {
  start: number;
  /** Exclusive. */
  end: number;
  /** Defined bytes inside the block (≤ end - start). */
  defined: number;
  /** Number of maximal defined runs merged into this block. */
  runs: number;
}

/**
 * Blocks: maximal defined runs merged across holes < gap bytes. This is the
 * navigation unit ("segments" in the legacy UI) and is identical in View and
 * Compare. It is based on definedness only.
 */
export function computeBlocks(image: MemoryImage, gap = DEFAULT_BLOCK_GAP): Block[] {
  const blocks: Block[] = [];
  let cur: Block | null = null;
  for (const r of image.runs()) {
    const rEnd = r.start + r.bytes.length;
    if (cur && r.start - cur.end < gap) {
      cur.end = rEnd;
      cur.defined += r.bytes.length;
      cur.runs++;
    } else {
      if (cur) blocks.push(cur);
      cur = { start: r.start, end: rEnd, defined: r.bytes.length, runs: 1 };
    }
  }
  if (cur) blocks.push(cur);
  return blocks;
}

/**
 * Payload regions: maximal stretches of bytes that are not the fill value
 * (0xFF by default; 0x00 too when `ignoreZero`), merged across fill/undefined
 * stretches < gap. On a fully padded image the blocks collapse to one, while
 * payload regions still show where the real content is.
 */
export function computePayload(image: MemoryImage, opts: { fill?: number; ignoreZero?: boolean; gap?: number } = {}): Block[] {
  const fill = opts.fill ?? 0xff;
  const gap = opts.gap ?? DEFAULT_BLOCK_GAP;
  const zero = !!opts.ignoreZero;
  const out: Block[] = [];
  let cur: Block | null = null;
  let lastPayloadEnd = -Infinity;
  for (const r of image.runs()) {
    const b = r.bytes;
    let i = 0;
    while (i < b.length) {
      // skip fill
      while (i < b.length && (b[i] === fill || (zero && b[i] === 0))) i++;
      if (i >= b.length) break;
      const s = i;
      while (i < b.length && !(b[i] === fill || (zero && b[i] === 0))) i++;
      const a = r.start + s;
      const e = r.start + i;
      if (cur && a - lastPayloadEnd < gap) {
        cur.end = e;
        cur.defined += e - a;
        cur.runs++;
      } else {
        if (cur) out.push(cur);
        cur = { start: a, end: e, defined: e - a, runs: 1 };
      }
      lastPayloadEnd = e;
    }
  }
  if (cur) out.push(cur);
  return out;
}

export interface ByteStats {
  defined: number;
  ff: number;
  zero: number;
  printable: number;
  /** Histogram of byte values. */
  histogram: Uint32Array;
  /** Shannon entropy in bits/byte over all defined bytes. */
  entropy: number;
}

export function byteStats(image: MemoryImage): ByteStats {
  const h = new Uint32Array(256);
  for (const r of image.runs()) {
    const b = r.bytes;
    for (let i = 0; i < b.length; i++) h[b[i]]++;
  }
  let printable = 0;
  for (let v = 0x20; v < 0x7f; v++) printable += h[v];
  return { defined: image.size, ff: h[0xff], zero: h[0], printable, histogram: h, entropy: entropyOf(h, image.size) };
}

export function entropyOf(hist: ArrayLike<number>, total: number): number {
  if (total <= 0) return 0;
  let e = 0;
  for (let v = 0; v < 256; v++) {
    const c = hist[v];
    if (c) {
      const p = c / total;
      e -= p * Math.log2(p);
    }
  }
  return e;
}
