import { describe, expect, it } from 'vitest';
import { detectShift, explainRegion } from '../../src/core/explain';
import { imageFrom } from '../../src/core/image';
import { diffImages } from '../../src/core/diff';
import { enc } from './helpers';

function rnd(n: number, seed: number): number[] {
  let x = seed;
  return Array.from({ length: n }, () => {
    x = (x * 1103515245 + 12345) >>> 0;
    return (x >>> 16) & 0xff;
  });
}

describe('explain (shift detection & region descriptions)', () => {
  it('detects code shifted by an insertion', () => {
    const body = rnd(4000, 7);
    const A = imageFrom([[0x0800_0000, body]]);
    const B = imageFrom([[0x0800_0000, [...body.slice(0, 1000), ...rnd(64, 99), ...body.slice(1000)]]]);
    const d = diffImages(A, B);
    // The tail after the insertion shows as one big modified region.
    const big = d.regions.reduce((m, r) => (r.end - r.start > m.end - m.start ? r : m));
    expect(detectShift(A, B, big.start + 64, big.end)).toMatchObject({ shift: 64 });
    expect(explainRegion(A, B, big)).toMatchObject({ kind: 'shift', shift: 64 });
  });

  it('explains the demo builds: the big region is the +64-byte code insertion', async () => {
    const { sampleHex } = await import('../../src/ui/sample');
    const { parseIntelHex } = await import('../../src/core/ihex');
    const A = parseIntelHex(sampleHex(1).bytes).image;
    const B = parseIntelHex(sampleHex(2).bytes).image;
    const d = diffImages(A, B);
    const big = d.regions.reduce((m, r) => (r.end - r.start > m.end - m.start ? r : m));
    expect(explainRegion(A, B, big)).toMatchObject({ kind: 'shift', shift: 64 });
  });

  it('detects negative shifts (deletion)', () => {
    const body = rnd(3000, 3);
    const A = imageFrom([[0x1000, body]]);
    const B = imageFrom([[0x1000, [...body.slice(0, 500), ...body.slice(532)]]]);
    expect(detectShift(A, B, 0x1000 + 600, 0x1000 + 2400)).toMatchObject({ shift: -32 });
  });

  it('does not invent shifts for unrelated random data', () => {
    const A = imageFrom([[0, rnd(2000, 1)]]);
    const B = imageFrom([[0, rnd(2000, 2)]]);
    expect(detectShift(A, B, 0, 2000)).toBeNull();
  });

  it('ignores fill: FF→FF shifted is not reported as a shift', () => {
    const A = imageFrom([[0, new Array(500).fill(0xff)]]);
    const B = imageFrom([[0, new Array(500).fill(0xff)]]);
    expect(detectShift(A, B, 0, 500)).toBeNull();
  });

  it('describes string changes with the whole string', () => {
    const A = imageFrom([[0x100, [0, ...enc('firmware v1.0.0'), 0]]]);
    const B = imageFrom([[0x100, [0, ...enc('firmware v1.1.0'), 0]]]);
    const [r] = diffImages(A, B).regions;
    expect(explainRegion(A, B, r)).toEqual({ kind: 'string', a: 'firmware v1.0.0', b: 'firmware v1.1.0', address: 0x101 });
  });

  it('describes small word changes', () => {
    const A = imageFrom([[0x200, [0x78, 0x56, 0x34, 0x12, 0x99, 0x99, 0x99, 0x99]]]);
    const B = imageFrom([[0x200, [0x79, 0x56, 0x34, 0x12, 0x99, 0x99, 0x99, 0x99]]]);
    const [r] = diffImages(A, B).regions;
    expect(explainRegion(A, B, r)).toEqual({ kind: 'word', size: 4, a: 0x12345678, b: 0x12345679, address: 0x200 });
  });

  it('describes added fill', () => {
    const A = imageFrom([[0, [1, 2, 3]]]);
    const B = imageFrom([[0, [1, 2, 3, ...new Array(40).fill(0xff)]]]);
    const [r] = diffImages(A, B).regions;
    expect(explainRegion(A, B, r)).toEqual({ kind: 'fill', value: 0xff, side: 'b' });
  });
});
