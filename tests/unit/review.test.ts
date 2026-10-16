/** Regression tests for findings of the adversarial code review. */
import { describe, expect, it } from 'vitest';
import { ImageBuilder } from '../../src/core/image';
import { parseIntelHex } from '../../src/core/ihex';
import { classifyRegions } from '../../src/core/classify';
import { diffImages } from '../../src/core/diff';
import { imageFrom } from '../../src/core/image';
import { writeIntelHex } from '../../src/core/write';
import { EOF, ela, enc, rec } from './helpers';

describe('review findings', () => {
  it('#1 overlap checking stays fast with many out-of-order runs (was quadratic)', () => {
    // One high record first, then 40k discontiguous records below it ("16 on / 16 off").
    const lines = [ela(0x0002), rec(0, 0xfff0, new Array(16).fill(1)), ela(0x0001)];
    const data = new Array(16).fill(0xab);
    for (let i = 0; i < 80_000; i++) {
      const a = i * 32;
      if (a % 0x10000 === 0) lines.push(ela(0x0001 + Math.floor(a / 0x10000)));
      lines.push(rec(0, a % 0x10000, data));
    }
    const t0 = performance.now();
    const r = parseIntelHex(enc(lines.concat(EOF).join('\n')));
    const ms = performance.now() - t0;
    expect(r.image.size).toBe(80_000 * 16 + 16);
    expect(ms).toBeLessThan(1000);
  });

  it('#1 overlap detection still exact after the index rewrite', () => {
    const b = new ImageBuilder();
    b.write(0x10, Uint8Array.of(1, 2));
    b.write(0x40, Uint8Array.of(3));
    b.write(0x00, Uint8Array.of(9)); // below, no overlap
    expect(b.write(0x11, Uint8Array.of(2, 7, 7))).toMatchObject({ start: 0x11, end: 0x12, count: 1, differs: false });
    expect(b.write(0x3f, Uint8Array.of(0, 5))).toMatchObject({ start: 0x40, end: 0x41, count: 1, differs: true });
    expect(b.write(0x100, Uint8Array.of(1))).toBeNull();
  });

  it('#5 overlap count is the bytes actually rewritten, not the bounding box', () => {
    const b = new ImageBuilder();
    b.write(0, new Uint8Array(8));
    b.write(16, new Uint8Array(8));
    const o = b.write(0, new Uint8Array(24));
    expect(o).toMatchObject({ start: 0, end: 24, count: 16 });
    const r = parseIntelHex(enc([rec(0, 0, new Array(8).fill(0)), rec(0, 16, new Array(8).fill(0)), rec(0, 0, new Array(24).fill(0)), EOF].join('\n')));
    expect(r.overlapBytes).toBe(16);
    expect(r.diagnostics[0].message).toMatch(/^16 bytes/);
  });

  it('#2 Thumb-2 branch fix-ups are recognised above 0x80000000', () => {
    function bl(at: number, target: number): number[] {
      const off = target - (at + 4);
      const s = off < 0 ? 1 : 0;
      const imm = off & 0x1ffffff;
      const j1 = (~((imm >> 23) & 1) ^ s) & 1;
      const j2 = (~((imm >> 22) & 1) ^ s) & 1;
      const hw1 = 0xf000 | (s << 10) | ((imm >> 12) & 0x3ff);
      const hw2 = 0xd000 | (j1 << 13) | (j2 << 11) | ((imm >> 1) & 0x7ff);
      return [hw1 & 0xff, hw1 >> 8, hw2 & 0xff, hw2 >> 8];
    }
    const base = 0x9000_0000;
    const mk = (d: number) =>
      Array.from({ length: 3 }, (_, k) => [...bl(base + k * 32, base + 0x4000 + k * 0x100 + d), ...new Array(28).fill(0x46)]).flat();
    const A = imageFrom([[base, mk(0)]]);
    const B = imageFrom([[base, mk(0x40)]]);
    expect(classifyRegions(A, B, diffImages(A, B).regions, { arch: 'cortex-m' }).map((i) => i.cls)).toEqual(['fixup', 'fixup', 'fixup']);
  });

  it('#6 line count and line endings include lines after the EOF record', () => {
    const body = [rec(0, 0, [1]), EOF, ...Array.from({ length: 100 }, () => 'junk')].join('\r\n') + '\r\n';
    const r = parseIntelHex(enc(body));
    expect(r.lines).toBe(102);
    expect(r.lineEnding).toBe('CRLF');
    const r2 = parseIntelHex(enc(writeIntelHex(imageFrom([[0, [1, 2]]])) + 'trailer\n'));
    expect(r2.lines).toBe(4);
  });
});

describe('concatenated files (content after EOF)', () => {
  const first = [ela(0x0800), rec(0, 0, [1, 2, 3, 4]), rec(5, 0, [0x08, 0, 0, 0x41]), EOF];
  const second = [ela(0x0810), rec(0, 0x10, [5, 6]), rec(5, 0, [0x08, 0x10, 0, 0x11]), EOF];
  const third = [rec(0, 0x20, [7])]; // no ELA: the base must have been reset to 0

  it('by default stops at EOF, says how many record lines were ignored', () => {
    const r = parseIntelHex(enc([...first, ...second, ...third].join('\n') + '\n'));
    expect(r.image.size).toBe(4);
    expect(r.ignoredRecordLines).toBe(5);
    expect(r.diagnostics[0].message).toMatch(/5 more lines of records are ignored/);
    expect(r.lines).toBe(9);
  });

  it('with includeAfterEof reads every image, resets the base, keeps the first start address', () => {
    const r = parseIntelHex(enc([...first, ...second, ...third].join('\n')), { includeAfterEof: true });
    expect(r.concatenated).toBe(2);
    expect(r.image.get(0x0800_0000)).toBe(1);
    expect(r.image.get(0x0810_0010)).toBe(5);
    expect(r.image.get(0x20)).toBe(7);
    expect(r.start).toEqual({ kind: 'linear', address: 0x0800_0041 });
    expect(r.diagnostics.filter((d) => d.severity === 'warning').map((d) => d.code)).toEqual(['no-eof']);
    expect(r.ignoredRecordLines).toBe(0);
  });
});
