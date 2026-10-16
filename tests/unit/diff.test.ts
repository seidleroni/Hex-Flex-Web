import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { ADDED, MODIFIED, REMOVED, SAME, classify, diffImages, regionAtOrAfter } from '../../src/core/diff';
import { imageFrom } from '../../src/core/image';
import { arbImageMap, mapToImage } from './helpers';

/** Naive per-address reference. */
function naive(a: Map<number, number>, b: Map<number, number>, pad: number | null) {
  const counts = [0, 0, 0, 0];
  const classes = new Map<number, number>();
  for (const addr of new Set([...a.keys(), ...b.keys()])) {
    const k = classify(a.get(addr) ?? 0, a.has(addr), b.get(addr) ?? 0, b.has(addr), pad) as number;
    counts[k]++;
    if (k) classes.set(addr, k);
  }
  return { counts, classes };
}

describe('diff (R-CMP-01..03, 05)', () => {
  it('classifies modified / added / removed / same', () => {
    const A = imageFrom([[0x100, [1, 2, 3, 4]]]);
    const B = imageFrom([
      [0x101, [2, 9]],
      [0x104, [5]],
    ]);
    const d = diffImages(A, B);
    expect(d.stats).toEqual({ same: 1, modified: 1, added: 1, removed: 2, union: 5 });
    const spans = Array.from({ length: d.spans.length }, (_, i) => [d.spans.starts[i], d.spans.ends[i], d.spans.kinds[i]]);
    expect(spans).toEqual([
      [0x100, 0x101, REMOVED],
      [0x102, 0x103, MODIFIED],
      [0x103, 0x104, REMOVED],
      [0x104, 0x105, ADDED],
    ]);
    // gap 0: 0x101 (same) sits between → regions merge with default gap 16
    expect(d.regions.length).toBe(1);
    expect(d.regions[0]).toMatchObject({ start: 0x100, end: 0x105, modified: 1, added: 1, removed: 2, spans: 4 });
  });

  it('identical images → no spans, all same', () => {
    const A = imageFrom([[0x0800_0000, Array.from({ length: 5000 }, (_, i) => i & 0xff)]]);
    const d = diffImages(A, A);
    expect(d.spans.length).toBe(0);
    expect(d.regions).toEqual([]);
    expect(d.stats.same).toBe(5000);
  });

  it('pad mode: padded vs unpadded builds compare equal; real content keeps added/removed', () => {
    const unpadded = imageFrom([[0, [1, 2]]]);
    const padded = imageFrom([[0, [1, 2, 0xff, 0xff, 0xff, 7]]]);
    expect(diffImages(unpadded, padded).stats).toMatchObject({ added: 4, same: 2 });
    const d = diffImages(unpadded, padded, { pad: 0xff });
    expect(d.stats).toMatchObject({ added: 1, same: 5, modified: 0, removed: 0 });
    expect(diffImages(padded, unpadded, { pad: 0xff }).stats).toMatchObject({ removed: 1, same: 5 });
  });

  it('regions split when changes are further apart than regionGap', () => {
    const A = imageFrom([[0, new Array(100).fill(0)]]);
    const B = imageFrom([[0, new Array(100).fill(0).map((v, i) => (i === 10 || i === 20 || i === 60 ? 1 : v))]]);
    expect(diffImages(A, B, { regionGap: 16 }).regions.map((r) => [r.start, r.end])).toEqual([
      [10, 21],
      [60, 61],
    ]);
    expect(diffImages(A, B, { regionGap: 0 }).regions.length).toBe(3);
  });

  it('regionAtOrAfter finds containing/next region', () => {
    const A = imageFrom([[0, new Array(100).fill(0)]]);
    const B = imageFrom([[0, new Array(100).fill(0).map((v, i) => (i === 10 || i === 60 ? 1 : v))]]);
    const { regions } = diffImages(A, B, { regionGap: 4 });
    expect(regionAtOrAfter(regions, 0)).toBe(0);
    expect(regionAtOrAfter(regions, 10)).toBe(0);
    expect(regionAtOrAfter(regions, 11)).toBe(1);
    expect(regionAtOrAfter(regions, 61)).toBe(2);
  });

  it('works across extents with masks (holes inside extents)', () => {
    const A = imageFrom([
      [0, [1]],
      [10, [2]],
    ]);
    const B = imageFrom([
      [5, [3]],
      [10, [2]],
    ]);
    expect(diffImages(A, B).stats).toEqual({ same: 1, modified: 0, added: 1, removed: 1, union: 3 });
  });

  for (const pad of [null, 0xff, 0x00]) {
    it(`property: matches naive reference (pad=${pad})`, () => {
      fc.assert(
        fc.property(arbImageMap({ maxAddr: 0x3000 }), arbImageMap({ maxAddr: 0x3000 }), fc.boolean(), (a, b, correlate) => {
          if (correlate) {
            // Make B a mutation of A so most bytes are shared (realistic).
            const nb = new Map(a);
            for (const [k, v] of b) if (k % 7 === 0) nb.set(k, v);
            b = nb;
          }
          const d = diffImages(mapToImage(a), mapToImage(b), { pad });
          const ref = naive(a, b, pad);
          expect([d.stats.same, d.stats.modified, d.stats.added, d.stats.removed]).toEqual(ref.counts);
          expect(d.stats.union).toBe(new Set([...a.keys(), ...b.keys()]).size);
          // spans are sorted, disjoint, homogeneous, cover exactly the changed addresses
          const covered = new Map<number, number>();
          let prev = -Infinity;
          for (let i = 0; i < d.spans.length; i++) {
            const s = d.spans.starts[i];
            const e = d.spans.ends[i];
            expect(s).toBeGreaterThanOrEqual(prev);
            expect(e).toBeGreaterThan(s);
            for (let x = s; x < e; x++) covered.set(x, d.spans.kinds[i]);
            prev = e;
          }
          expect(covered).toEqual(ref.classes);
          // region totals equal span totals
          const tot = d.regions.reduce((t, r) => t + r.modified + r.added + r.removed, 0);
          expect(tot).toBe(d.stats.modified + d.stats.added + d.stats.removed);
        }),
        { numRuns: 200 },
      );
    });
  }

  it('property: symmetry — diff(B, A) swaps added/removed', () => {
    fc.assert(
      fc.property(arbImageMap({ maxAddr: 0x5000 }), arbImageMap({ maxAddr: 0x5000 }), (a, b) => {
        const A = mapToImage(a);
        const B = mapToImage(b);
        const ab = diffImages(A, B).stats;
        const ba = diffImages(B, A).stats;
        expect(ba).toEqual({ ...ab, added: ab.removed, removed: ab.added });
        expect(diffImages(A, A).stats.same).toBe(A.size);
      }),
      { numRuns: 150 },
    );
  });

  it('classify truth table', () => {
    expect(classify(1, true, 1, true, null)).toBe(SAME);
    expect(classify(1, true, 2, true, null)).toBe(MODIFIED);
    expect(classify(0xff, true, 0, false, 0xff)).toBe(SAME);
    expect(classify(0xfe, true, 0, false, 0xff)).toBe(REMOVED);
    expect(classify(0, false, 0xff, true, 0xff)).toBe(SAME);
    expect(classify(0, false, 0x12, true, 0xff)).toBe(ADDED);
    expect(classify(0, false, 0, false, null)).toBe(-1);
  });
});
