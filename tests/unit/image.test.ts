import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { EXTENT_MERGE_GAP, ImageBuilder, MemoryImage, imageFrom } from '../../src/core/image';
import { arbImageMap, mapToImage, toMap } from './helpers';

describe('MemoryImage / ImageBuilder', () => {
  it('empty image', () => {
    const img = new ImageBuilder().finalize();
    expect(img.isEmpty).toBe(true);
    expect(img.size).toBe(0);
    expect(img.start).toBe(0);
    expect(img.end).toBe(0);
    expect(img.get(0)).toBe(-1);
    expect([...img.runs()]).toEqual([]);
  });

  it('merges sequential writes into one extent with no mask', () => {
    const img = imageFrom([
      [0x100, [1, 2, 3]],
      [0x103, [4, 5]],
    ]);
    expect(img.extents.length).toBe(1);
    expect(img.extents[0].mask).toBeNull();
    expect([...img.extents[0].bytes]).toEqual([1, 2, 3, 4, 5]);
    expect(img.start).toBe(0x100);
    expect(img.end).toBe(0x105);
  });

  it('merges out-of-order touching writes', () => {
    const img = imageFrom([
      [0x105, [6]],
      [0x100, [1, 2, 3, 4, 5]],
    ]);
    expect([...img.runs()].length).toBe(1);
    expect(img.get(0x105)).toBe(6);
  });

  it('small holes live inside an extent mask; large holes split extents', () => {
    const img = imageFrom([
      [0, [1]],
      [1 + EXTENT_MERGE_GAP, [2]], // hole of exactly EXTENT_MERGE_GAP → same extent
      [1 + EXTENT_MERGE_GAP + 1 + EXTENT_MERGE_GAP + 1, [3]], // hole of GAP+1 → new extent
    ]);
    expect(img.extents.length).toBe(2);
    expect(img.extents[0].mask).not.toBeNull();
    expect(img.runCount).toBe(3);
    expect(img.size).toBe(3);
    expect(img.get(1)).toBe(-1);
    expect(img.get(1 + EXTENT_MERGE_GAP)).toBe(2);
  });

  it('later writes win on overlap and the overlap is reported', () => {
    const b = new ImageBuilder();
    expect(b.write(0x10, Uint8Array.of(1, 2, 3, 4))).toBeNull();
    const o = b.write(0x12, Uint8Array.of(9, 4, 7));
    expect(o).toEqual({ start: 0x12, end: 0x14, count: 2, differs: true });
    const img = b.finalize();
    expect([...img.slice(0x10, 10)]).toEqual([1, 2, 9, 4, 7]);
  });

  it('identical rewrites are reported as non-differing overlaps', () => {
    const b = new ImageBuilder();
    b.write(0, Uint8Array.of(1, 2, 3));
    b.write(0x100, Uint8Array.of(5));
    expect(b.write(1, Uint8Array.of(2, 3))).toEqual({ start: 1, end: 3, count: 2, differs: false });
  });

  it('detects overlap with an earlier, non-adjacent pending run', () => {
    const b = new ImageBuilder();
    b.write(0x1000, new Uint8Array(16).fill(0xaa));
    b.write(0x5000, new Uint8Array(16).fill(0xbb));
    b.write(0x9000, new Uint8Array(16).fill(0xcc));
    const o = b.write(0x100f, Uint8Array.of(0xaa, 1));
    expect(o).toEqual({ start: 0x100f, end: 0x1010, count: 1, differs: false });
    const img = b.finalize();
    expect(img.get(0x1010)).toBe(1);
  });

  it('read() fills value and mask across holes and extents', () => {
    const img = imageFrom([
      [0x10, [1, 2]],
      [0x14, [3]],
      [0x1000, [4]],
    ]);
    const out = new Uint8Array(8);
    const mask = new Uint8Array(8);
    img.read(0x10, 8, out, mask);
    expect([...mask]).toEqual([1, 1, 0, 0, 1, 0, 0, 0]);
    expect([...out]).toEqual([1, 2, 0, 0, 3, 0, 0, 0]);
  });

  it('slice() stops at the first hole', () => {
    const img = imageFrom([
      [0, [1, 2, 3]],
      [4, [5]],
    ]);
    expect([...img.slice(1, 10)]).toEqual([2, 3]);
    expect([...img.slice(3, 10)]).toEqual([]);
  });

  it('handles addresses above 2^31 and up to 2^32-1 without sign problems', () => {
    const img = imageFrom([[0xffff_fffe, [1, 2]]]);
    expect(img.start).toBe(0xffff_fffe);
    expect(img.end).toBe(0x1_0000_0000);
    expect(img.get(0xffff_ffff)).toBe(2);
  });

  it('property: builder agrees with a Map model under arbitrary write order and overlaps', () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ addr: fc.integer({ min: 0, max: 4000 }), bytes: fc.uint8Array({ minLength: 1, maxLength: 64 }) }), { maxLength: 40 }),
        (writes) => {
          const model = new Map<number, number>();
          const b = new ImageBuilder();
          for (const w of writes) {
            let overlapCount = 0;
            let differs = false;
            for (let i = 0; i < w.bytes.length; i++) {
              if (model.has(w.addr + i)) {
                overlapCount++;
                if (model.get(w.addr + i) !== w.bytes[i]) differs = true;
              }
            }
            const o = b.write(w.addr, w.bytes);
            expect(o !== null).toBe(overlapCount > 0);
            if (o) {
              expect(o.count).toBe(overlapCount);
              // differs compares against any earlier value, so it is at least as true as the model's
              if (differs) expect(o.differs).toBe(true);
            }
            for (let i = 0; i < w.bytes.length; i++) model.set(w.addr + i, w.bytes[i]);
          }
          const img = b.finalize();
          expect(toMap(img)).toEqual(model);
          expect(img.size).toBe(model.size);
          // structural invariants
          let prevEnd = -Infinity;
          for (const x of img.extents) {
            expect(x.start - prevEnd).toBeGreaterThan(EXTENT_MERGE_GAP);
            if (x.mask) {
              expect(x.mask[0]).toBe(1);
              expect(x.mask[x.mask.length - 1]).toBe(1);
            }
            prevEnd = x.start + x.bytes.length;
          }
          // runs are maximal
          let prevRunEnd = -Infinity;
          for (const r of img.runs()) {
            expect(r.start).toBeGreaterThan(prevRunEnd);
            prevRunEnd = r.start + r.bytes.length;
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it('property: get/read agree with the model', () => {
    fc.assert(
      fc.property(arbImageMap({ maxAddr: 0x20000 }), fc.integer({ min: 0, max: 0x30000 }), fc.integer({ min: 1, max: 700 }), (m, a, len) => {
        const img = mapToImage(m);
        const out = new Uint8Array(len);
        const mask = new Uint8Array(len);
        img.read(a, len, out, mask);
        for (let i = 0; i < len; i++) {
          const v = m.get(a + i);
          expect(mask[i]).toBe(v === undefined ? 0 : 1);
          expect(out[i]).toBe(v ?? 0);
          expect(img.get(a + i)).toBe(v ?? -1);
        }
      }),
      { numRuns: 200 },
    );
  });

  it('concat() returns defined bytes in address order', () => {
    const img = new MemoryImage([]);
    expect(img.concat().length).toBe(0);
    const img2 = imageFrom([
      [0x500, [3]],
      [0x100, [1, 2]],
    ]);
    expect([...img2.concat()]).toEqual([1, 2, 3]);
  });
});
