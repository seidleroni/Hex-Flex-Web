import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { BAND_DATA, BAND_GAP, buildLayout } from '../../src/core/layout';
import { imageFrom } from '../../src/core/image';
import { computeBlocks, computePayload } from '../../src/core/analyze';
import { arbImageMap, mapToImage } from './helpers';

describe('layout (R-VIEW-01)', () => {
  it('collapses one or more fully empty rows into a single gap row with the exact hole', () => {
    const img = imageFrom([
      [0x1000, new Array(20).fill(1)], // rows 0x1000, 0x1010
      [0x1023, [2]], // row 0x1020 (adjacent row → same band)
      [0x1050, [3]], // rows 0x1030, 0x1040 empty → gap
    ]);
    const L = buildLayout([img]);
    expect(L.bands.map((b) => [b.kind, b.row, b.rows, b.start, b.end])).toEqual([
      [BAND_DATA, 0, 3, 0x1000, 0x1030],
      [BAND_GAP, 3, 1, 0x1024, 0x1050],
      [BAND_DATA, 4, 1, 0x1050, 0x1060],
    ]);
    expect(L.totalRows).toBe(5);
    expect(L.rowAddress(2)).toBe(0x1020);
    expect(L.rowAddress(3)).toBe(-1);
    expect(L.rowOfAddress(0x1035)).toEqual({ row: 3, exact: false });
    expect(L.rowOfAddress(0x1027)).toEqual({ row: 2, exact: true }); // undefined byte inside a data row
    expect(L.rowOfAddress(0x1055)).toEqual({ row: 4, exact: true });
    expect(L.rowOfAddress(0x10)).toEqual({ row: 0, exact: false });
    expect(L.rowOfAddress(0x9999)).toEqual({ row: 4, exact: false });
  });

  it('two images share rows (compare layout)', () => {
    const A = imageFrom([[0x00, [1]]]);
    const B = imageFrom([[0x10, [1]]]);
    const L = buildLayout([A, B]);
    expect(L.bands.length).toBe(1);
    expect(L.totalRows).toBe(2);
  });

  it('empty layout', () => {
    const L = buildLayout([imageFrom([])]);
    expect(L.totalRows).toBe(0);
    expect(L.rowAddress(0)).toBe(-1);
  });

  it('property: every defined byte maps to exactly the row that shows it; rows are monotonic', () => {
    fc.assert(
      fc.property(arbImageMap(), arbImageMap(), fc.constantFrom(8, 16, 32), (a, b, bpr) => {
        const L = buildLayout([mapToImage(a), mapToImage(b)], bpr);
        let prevAddr = -Infinity;
        let rowCount = 0;
        for (const band of L.bands) {
          expect(band.row).toBe(rowCount);
          rowCount += band.rows;
          if (band.kind === BAND_DATA) {
            expect(band.start % bpr).toBe(0);
            expect(band.start).toBeGreaterThan(prevAddr);
            prevAddr = band.end - 1;
          } else {
            expect(band.end - band.start).toBeGreaterThan(0);
          }
        }
        expect(rowCount).toBe(L.totalRows);
        for (const addr of [...a.keys(), ...b.keys()]) {
          const { row, exact } = L.rowOfAddress(addr);
          expect(exact).toBe(true);
          const ra = L.rowAddress(row);
          expect(addr - ra).toBeGreaterThanOrEqual(0);
          expect(addr - ra).toBeLessThan(bpr);
        }
        // no two consecutive gap bands; gaps never at the ends
        for (let i = 0; i < L.bands.length; i++) {
          if (L.bands[i].kind === BAND_GAP) {
            expect(i).toBeGreaterThan(0);
            expect(i).toBeLessThan(L.bands.length - 1);
            expect(L.bands[i - 1].kind).toBe(BAND_DATA);
            expect(L.bands[i + 1].kind).toBe(BAND_DATA);
          }
        }
      }),
      { numRuns: 200 },
    );
  });
});

describe('blocks and payload (R-IMG-02)', () => {
  it('merges runs across holes < 1 KiB only', () => {
    const img = imageFrom([
      [0x0, [1]],
      [0x0 + 1 + 1023, [2]], // hole 1023 → merged
      [0x400 + 1 + 1024, [3]], // hole 1024 → new block
    ]);
    const blocks = computeBlocks(img);
    expect(blocks.map((b) => [b.start, b.end, b.defined, b.runs])).toEqual([
      [0, 0x401, 2, 2],
      [0x801, 0x802, 1, 1],
    ]);
  });

  it('payload ignores 0xFF fill so a fully padded image still shows its content regions', () => {
    const bytes = new Array(0x4000).fill(0xff);
    bytes.splice(0x10, 4, 1, 2, 3, 4);
    bytes.splice(0x3000, 2, 9, 9);
    const img = imageFrom([[0x0800_0000, bytes]]);
    expect(computeBlocks(img).length).toBe(1);
    const p = computePayload(img);
    expect(p.map((b) => [b.start - 0x0800_0000, b.end - 0x0800_0000, b.defined])).toEqual([
      [0x10, 0x14, 4],
      [0x3000, 0x3002, 2],
    ]);
  });
});
