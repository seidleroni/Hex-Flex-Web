import fc from 'fast-check';
import { imageFrom, type MemoryImage } from '../../src/core/image';

export const enc = (s: string) => new TextEncoder().encode(s);

/** Build a valid Intel HEX record line (without EOL). */
export function rec(type: number, offset: number, data: number[] = []): string {
  const bytes = [data.length, (offset >> 8) & 0xff, offset & 0xff, type, ...data];
  const sum = bytes.reduce((a, b) => a + b, 0);
  return ':' + [...bytes, (0x100 - (sum & 0xff)) & 0xff].map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('');
}

export const EOF = ':00000001FF';

export function ela(upper: number): string {
  return rec(0x04, 0, [(upper >> 8) & 0xff, upper & 0xff]);
}

export function esa(segment: number): string {
  return rec(0x02, 0, [(segment >> 8) & 0xff, segment & 0xff]);
}

export function hexFile(...lines: string[]): Uint8Array {
  return enc(lines.join('\n') + '\n');
}

/** Image → Map(address → byte). */
export function toMap(img: MemoryImage): Map<number, number> {
  const m = new Map<number, number>();
  for (const r of img.runs()) for (let i = 0; i < r.bytes.length; i++) m.set(r.start + i, r.bytes[i]);
  return m;
}

export function mapToImage(m: Map<number, number>): MemoryImage {
  const addrs = [...m.keys()].sort((a, b) => a - b);
  const chunks: Array<[number, number[]]> = [];
  for (const a of addrs) {
    const last = chunks[chunks.length - 1];
    if (last && last[0] + last[1].length === a) last[1].push(m.get(a)!);
    else chunks.push([a, [m.get(a)!]]);
  }
  return imageFrom(chunks);
}

/**
 * Arbitrary sparse image: a few clusters at random bases (some near interesting
 * boundaries), each with runs separated by random holes.
 */
export const arbImageMap = (opts: { maxAddr?: number } = {}) =>
  fc
    .array(
      fc.record({
        base: fc.oneof(
          fc.integer({ min: 0, max: opts.maxAddr ?? 0xffff_f000 }),
          fc.constantFrom(0, 0xfff0, 0x0800_0000, 0x0801_fff8, 0x8000_0000, 0xffff_ff00),
        ),
        runs: fc.array(fc.record({ hole: fc.integer({ min: 0, max: 600 }), bytes: fc.uint8Array({ minLength: 1, maxLength: 300 }) }), {
          minLength: 1,
          maxLength: 6,
        }),
      }),
      { minLength: 0, maxLength: 4 },
    )
    .map((clusters) => {
      const m = new Map<number, number>();
      for (const c of clusters) {
        let a = c.base;
        for (const r of c.runs) {
          a += r.hole;
          for (const b of r.bytes) {
            if (a > 0xffff_ffff) break;
            m.set(a++, b);
          }
        }
      }
      return m;
    });
