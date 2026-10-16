import { describe, expect, it } from 'vitest';
import { classCounts, classifyRegions, isMovedByte } from '../../src/core/classify';
import { diffImages } from '../../src/core/diff';
import { imageFrom } from '../../src/core/image';
import { enc } from './helpers';

function rnd(n: number, seed: number): number[] {
  let x = seed;
  return Array.from({ length: n }, () => {
    x = (x * 1103515245 + 12345) >>> 0;
    return (x >>> 16) & 0xff;
  });
}

function le(v: number): number[] {
  return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
}

describe('region classification', () => {
  it('separates moved code, pointer fix-ups, text, padding and a real edit', () => {
    // A: [header with 4 pointers][code 3000][string][tail]
    const code = rnd(3000, 11);
    const ptrsA = [0x0800_1000, 0x0800_1100, 0x0800_1200, 0x0800_1300];
    const header = (ptrs: number[]) => ptrs.flatMap(le);
    const gapBytes = new Array(32).fill(0x11); // separates pointer words into distinct regions
    const head = (ptrs: number[]) => [...header([ptrs[0]]), ...gapBytes, ...header([ptrs[1]]), ...gapBytes, ...header([ptrs[2]]), ...gapBytes, ...header([ptrs[3]]), ...gapBytes];
    const strA = [0, ...enc('firmware v1.0.0'), 0];
    const strB = [0, ...enc('firmware v1.1.0'), 0];
    const A = imageFrom([[0x0800_0000, [...head(ptrsA), ...code, ...strA, ...new Array(64).fill(0x22)]]]);
    // B: pointers +0x40, 64 bytes inserted before the code, a real edit inside the code, string bumped, padding added.
    const codeB = [...rnd(64, 5), ...code];
    codeB[2000] ^= 0xff;
    const ptrsB = ptrsA.map((p) => p + 0x40);
    const B = imageFrom([
      [0x0800_0000, [...head(ptrsB), ...codeB, ...strB, ...new Array(64).fill(0x22)]],
      [0x0900_0000, new Array(256).fill(0xff)],
    ]);
    const d = diffImages(A, B);
    const infos = classifyRegions(A, B, d.regions, { arch: 'cortex-m' });
    const counts = classCounts(infos);
    expect(counts.fixup).toBe(4); // the four pointers: delta +0x40 recurs (and matches the shift)
    expect(counts.padding).toBe(1);
    // The shifted code region contains real changes (64 inserted bytes, one flipped byte),
    // so it is an edit that still carries its shift.
    const moved = infos.find((i) => i.shift !== undefined)!;
    expect(moved.shift).toBe(64);
    expect(moved.cls).toBe('edit');
    const fix = infos.find((i) => i.cls === 'fixup')!;
    expect(fix.delta).toBe(0x40);
    // Inside the moved region, almost every modified byte is "moved"; the flipped one is not.
    const mi = infos.indexOf(moved);
    const r = d.regions[mi];
    let movedBytes = 0;
    let real = 0;
    for (let x = r.start; x < r.end; x++) {
      if (A.get(x) === B.get(x)) continue;
      if (isMovedByte(A, B, x, moved)) movedBytes++;
      else real++;
    }
    expect(movedBytes).toBeGreaterThan(real * 10);
  });

  it('text and added/removed regions', () => {
    const A = imageFrom([[0x100, [0, ...enc('Build 2026-03-02'), 0, 1, 2, 3]]]);
    const B = imageFrom([
      [0x100, [0, ...enc('Build 2026-10-15'), 0, 1, 2, 3]],
      [0x2000, [5, 6, 7, 8]],
    ]);
    const d = diffImages(A, B);
    const infos = classifyRegions(A, B, d.regions, { arch: 'cortex-m' });
    expect(infos.map((i) => i.cls)).toEqual(['text', 'added']);
    expect(infos[0]).toMatchObject({ a: 'Build 2026-03-02', b: 'Build 2026-10-15' });
    expect(classifyRegions(B, A, diffImages(B, A).regions, { arch: 'cortex-m' }).map((i) => i.cls)).toEqual(['text', 'removed']);
  });

  it('a lone word change with a unique delta is an edit, not a fix-up', () => {
    const A = imageFrom([[0, [...le(0x1234), ...new Array(60).fill(7)]]]);
    const B = imageFrom([[0, [...le(0x1299), ...new Array(60).fill(7)]]]);
    expect(classifyRegions(A, B, diffImages(A, B).regions, { arch: 'cortex-m' })).toEqual([{ cls: 'edit', delta: 0x65 }]);
  });

  it('respects the time budget (cheap fallback, never throws)', () => {
    const A = imageFrom([[0, rnd(20000, 1)]]);
    const B = imageFrom([[0, rnd(20000, 2)]]);
    const d = diffImages(A, B, { regionGap: 0 });
    const infos = classifyRegions(A, B, d.regions, { budgetMs: 0 });
    expect(infos.length).toBe(d.regions.length);
  });
});

describe('Thumb-2 branch fix-ups', () => {
  /** Encode BL from `at` to `target` (T1). */
  function bl(at: number, target: number): number[] {
    const off = target - (at + 4);
    const s = off < 0 ? 1 : 0;
    const imm = off & 0x1ffffff;
    const i1 = (imm >> 23) & 1;
    const i2 = (imm >> 22) & 1;
    const j1 = (~i1 ^ s) & 1;
    const j2 = (~i2 ^ s) & 1;
    const hw1 = 0xf000 | (s << 10) | ((imm >> 12) & 0x3ff);
    const hw2 = 0xd000 | (j1 << 13) | (j2 << 11) | ((imm >> 1) & 0x7ff);
    return [hw1 & 0xff, hw1 >> 8, hw2 & 0xff, hw2 >> 8];
  }

  it('decodes BL targets forward and backward', async () => {
    const { thumbBranch } = await import('../../src/core/classify');
    for (const [at, target] of [
      [0x0800_1000, 0x0800_2000],
      [0x0800_2000, 0x0800_1002],
      [0x0800_0100, 0x0880_0000],
    ]) {
      const img = imageFrom([[at, bl(at, target)]]);
      expect(thumbBranch(img, at)).toEqual({ kind: 'bl', target });
    }
  });

  it('calls re-linked by a moved callee are fix-ups', () => {
    const filler = new Array(28).fill(0x46); // keeps each call in its own region
    const callsA: number[] = [];
    const callsB: number[] = [];
    for (let k = 0; k < 5; k++) {
      const at = 0x0800_0000 + k * 32;
      callsA.push(...bl(at, 0x0800_4000 + k * 0x100), ...filler);
      callsB.push(...bl(at, 0x0800_4000 + k * 0x100 + 0x40), ...filler);
    }
    const A = imageFrom([[0x0800_0000, callsA]]);
    const B = imageFrom([[0x0800_0000, callsB]]);
    const infos = classifyRegions(A, B, diffImages(A, B).regions, { arch: 'cortex-m' });
    expect(infos.length).toBe(5);
    for (const i of infos) {
      expect(i.cls).toBe('fixup');
      expect(i.delta).toBe(0x40);
      expect(i.branch?.kind).toBe('bl');
    }
  });
});

describe('fix-up false positives', () => {
  it('counters bumped by +1 in several places stay edits', () => {
    const words = (vals: number[]) => vals.flatMap((v) => [...le(v), ...new Array(28).fill(9)]);
    const A = imageFrom([[0x0800_0000, words([100, 200, 300, 400])]]);
    const B = imageFrom([[0x0800_0000, words([101, 201, 301, 401])]]);
    expect(classifyRegions(A, B, diffImages(A, B).regions, { arch: 'cortex-m' }).map((i) => i.cls)).toEqual(['edit', 'edit', 'edit', 'edit']);
  });

  it('non-address words with a common delta stay edits', () => {
    const words = (vals: number[]) => vals.flatMap((v) => [...le(v), ...new Array(28).fill(9)]);
    const A = imageFrom([[0x0800_0000, words([0x5000, 0x6000, 0x7000])]]);
    const B = imageFrom([[0x0800_0000, words([0x5040, 0x6040, 0x7040])]]);
    expect(classifyRegions(A, B, diffImages(A, B).regions, { arch: 'cortex-m' }).map((i) => i.cls)).toEqual(['edit', 'edit', 'edit']);
  });
});

describe('dominant component', () => {
  it('a 200-byte removal with one modified byte at its edge is "removed", not "edit"', () => {
    const A = imageFrom([[0x100, [7, ...new Array(200).fill(0x33)]]]);
    const B = imageFrom([[0x100, [8]]]);
    const d = diffImages(A, B);
    expect(d.regions.length).toBe(1);
    expect(classifyRegions(A, B, d.regions, { arch: 'cortex-m' }).map((i) => i.cls)).toEqual(['removed']);
    expect(classifyRegions(B, A, diffImages(B, A).regions, { arch: 'cortex-m' }).map((i) => i.cls)).toEqual(['added']);
  });
});

describe('edits inside moved content', () => {
  it('moved code with a real edit inside is an edit (and keeps its shift); without it, moved', () => {
    const body = rnd(4000, 21);
    const A = imageFrom([[0x0800_0000, body]]);
    const plain = [...body.slice(0, 1000), ...rnd(64, 3), ...body.slice(1000)];
    const edited = plain.slice();
    for (let i = 3000; i < 3100; i++) edited[i] ^= 0x5a; // a real 100-byte change inside the moved part
    const pick = (B: ReturnType<typeof imageFrom>) => {
      const d = diffImages(A, B);
      const infos = classifyRegions(A, B, d.regions, { arch: 'cortex-m' });
      const big = d.regions.reduce((m, r) => (r.end - r.start > m.end - m.start ? r : m));
      return infos[big.index];
    };
    // The 64 inserted bytes are themselves real content; aligned code is noise.
    const p = pick(imageFrom([[0x0800_0000, plain]]));
    expect(p.shift).toBe(64);
    expect(p.residual).toBeLessThanOrEqual(64 + 8);
    const e = pick(imageFrom([[0x0800_0000, edited]]));
    expect(e).toMatchObject({ cls: 'edit', shift: 64 });
    expect(e.residual).toBeGreaterThanOrEqual(100);
  });
});

describe('re-linked calls inside moved code', () => {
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

  it('do not count as residual edits', () => {
    const base = 0x0800_0000;
    const code = rnd(3000, 77);
    // Three calls from unmoved code establish the callee delta (+0x100) as a common re-link.
    const header = (d: number) => Array.from({ length: 3 }, (_, k) => [...bl(base + k * 32, base + 0x8000 + k * 0x10 + d), ...new Array(28).fill(0x46)]).flat();
    const calleeA = base + 0x9000;
    const mk = (shift: number, d: number) => {
      const body = code.slice();
      const at = 96 + shift + 1500; // address (offset) of a call inside the moved part
      body.splice(1500, 4, ...bl(base + at, calleeA + d));
      return [...header(d), ...rnd(shift, 9), ...body];
    };
    const A = imageFrom([[base, mk(0, 0)]]);
    const B = imageFrom([[base, mk(64, 0x100)]]);
    const d = diffImages(A, B);
    const infos = classifyRegions(A, B, d.regions, { arch: 'cortex-m' });
    const big = d.regions.reduce((m, r) => (r.end - r.start > m.end - m.start ? r : m));
    const info = infos[big.index];
    expect(info.shift).toBe(64);
    // Only the 64 inserted bytes remain as residual; the re-linked call is excluded.
    expect(info.residual).toBeLessThanOrEqual(64 + 2);
  });
});

describe('several shift zones', () => {
  it('two insertions (+64, then +76 overall) leave no residual beyond the inserted bytes', () => {
    const code = rnd(8000, 5);
    const A = imageFrom([[0x0800_0000, code]]);
    const B = imageFrom([[0x0800_0000, [...code.slice(0, 1000), ...rnd(64, 1), ...code.slice(1000, 5000), ...rnd(12, 2), ...code.slice(5000)]]]);
    const d = diffImages(A, B);
    const infos = classifyRegions(A, B, d.regions, { arch: 'cortex-m' });
    const big = d.regions.reduce((m, r) => (r.end - r.start > m.end - m.start ? r : m));
    const info = infos[big.index];
    expect(info.shift).toBe(64);
    // 64 + 12 inserted bytes, plus at most a chunk-boundary's worth of slack
    expect(info.residual).toBeLessThan(64 + 12 + 40);
  });
});

describe('never hide a real change (safety rules)', () => {
  it('generic architecture: no Thumb/pointer re-link guesses (AVR branch opcodes look like BL prefixes)', async () => {
    const { detectArch } = await import('../../src/core/classify');
    // AVR-like code: brbs/brbc opcodes (0xF0xx–0xF7xx little-endian) in several places changed the same way.
    const mk = (k: number) => Array.from({ length: 6 }, (_, i) => [0x09, 0xf0 + (i % 4), 0x08 + k, 0xf4, ...new Array(28).fill(0x0c)]).flat();
    const A = imageFrom([[0x0000, mk(0)]]);
    const B = imageFrom([[0x0000, mk(1)]]);
    expect(detectArch(A, B)).toBe('generic');
    const infos = classifyRegions(A, B, diffImages(A, B).regions);
    expect(infos.every((i) => i.cls === 'edit')).toBe(true);
  });

  it('Cortex-M is detected from a plausible vector table', async () => {
    const { detectArch } = await import('../../src/core/classify');
    // SP, Reset, NMI, HardFault, then reserved / unused entries.
    const vt = [...le(0x2000_8000), ...le(0x0800_0101), ...le(0x0800_0105), ...le(0x0800_0105), ...new Array(0x200).fill(0)];
    expect(detectArch(imageFrom([[0x0800_0000, vt]]), imageFrom([[0x2000_0000, [1]]]))).toBe('cortex-m');
    // Behind a boot header (nRF51 MBR + SoftDevice: vectors at 0x1000).
    const mbr = [...le(0x0000_07c0), ...le(0x0000_06d1), ...new Array(0x1000 - 8).fill(0x5a)];
    const behind = imageFrom([[0, [...mbr, ...le(0x2000_1500), ...le(0x1101), ...le(0x1105), ...le(0x1105), ...new Array(0x200).fill(0)]]]);
    expect(detectArch(behind, behind)).toBe('cortex-m');
    // i.MX RT image vector table at +0x1000 with its self pointer (Teensy 4.x).
    const ivt = [0xd1, 0x00, 0x20, 0x40, ...le(0x6000_102c), 0, 0, 0, 0, 0, 0, 0, 0, ...le(0x6000_1020), ...le(0x6000_1000), ...new Array(64).fill(0)];
    const imx = imageFrom([[0x6000_0000, [...new Array(0x1000).fill(0xff), ...ivt]]]);
    expect(detectArch(imx, imx)).toBe('cortex-m');
  });

  it('random bytes are never taken for Cortex-M code', async () => {
    const { detectArch } = await import('../../src/core/classify');
    for (const [base, seed] of [[0, 1], [0x0800_0000, 2], [0x2000_0000, 3], [0x1000_0000, 4]]) {
      const img = imageFrom([[base, rnd(70000, seed)]]);
      expect(detectArch(img, img), `base 0x${base.toString(16)}`).toBe('generic');
    }
  });

  it('an edited table of address-like values (all +0x40) is one region, not a recurring re-link', () => {
    const table = (d: number) => Array.from({ length: 10 }, (_, i) => le(0x0800_1000 + i * 0x100 + d)).flat();
    const A = imageFrom([[0x0800_0000, [...table(0), ...new Array(64).fill(7)]]]);
    const B = imageFrom([[0x0800_0000, [...table(0x40), ...new Array(64).fill(7)]]]);
    expect(classifyRegions(A, B, diffImages(A, B).regions, { arch: 'cortex-m' }).map((i) => i.cls)).toEqual(['edit']);
  });

  it('a 2-byte constant change inside a large moved region keeps the region visible', () => {
    const code = rnd(6000, 31);
    const A = imageFrom([[0x0800_0000, code]]);
    const b = [...code.slice(0, 800), ...rnd(32, 4), ...code.slice(800)];
    b[3000] ^= 0x10;
    b[3001] ^= 0x01;
    const B = imageFrom([[0x0800_0000, b]]);
    const d = diffImages(A, B);
    const infos = classifyRegions(A, B, d.regions, { arch: 'cortex-m' });
    // The region containing the edited constant must not be classed as noise.
    const hit = d.regions.find((r) => r.start <= 0x0800_0000 + 3000 && 0x0800_0000 + 3000 < r.end)!;
    expect(['edit', 'text', 'added', 'removed']).toContain(infos[hit.index].cls);
  });

  it('short regions in repetitive code are not "moved" (self-similar period)', () => {
    const unit = [0x91, 0x60, 0x13, 0xf0, 0xf3, 0xf8, 0x12, 0x90, 0x20, 0x98, 0xa8, 0x42];
    const A = imageFrom([[0x100, Array.from({ length: 4 }, () => unit).flat()]]);
    const bb = Array.from({ length: 4 }, () => unit).flat();
    bb[16] = 0x55;
    const B = imageFrom([[0x100, bb]]);
    expect(classifyRegions(A, B, diffImages(A, B).regions, { arch: 'cortex-m' }).map((i) => i.cls)).toEqual(['edit']);
  });
});
