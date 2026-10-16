import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { CRC_SPECS, Crc, SUM_SPECS, crc, crc32 } from '../../src/core/checksum';
import { addr, addrGrouped, hex, parseAddress, size } from '../../src/core/format';
import { extractStrings, findAll, parseHexPattern, textPattern } from '../../src/core/search';
import { decodeVectorTable, inspectAt } from '../../src/core/inspect';
import { imageFrom } from '../../src/core/image';
import { writeBinary } from '../../src/core/write';
import { byteStats } from '../../src/core/analyze';
import { enc } from './helpers';
import { createHash } from 'node:crypto';
import { crc32 as zlibCrc32 } from 'node:zlib';

describe('checksums (R-IMG-04)', () => {
  for (const spec of CRC_SPECS) {
    it(`${spec.name} check value`, () => {
      // Word-swapped specs only equal their catalogue value on whole words; check them separately.
      if (spec.wordSwap) return;
      expect(crc(spec.id, enc('123456789')).toString(16)).toBe(spec.check.toString(16));
    });
  }

  it('CRC-32 matches node:zlib on random data, incrementally', () => {
    fc.assert(
      fc.property(fc.array(fc.uint8Array({ maxLength: 300 }), { maxLength: 6 }), (chunks) => {
        const c = new Crc(CRC_SPECS[0]);
        for (const ch of chunks) c.update(ch);
        const all = Buffer.concat(chunks);
        expect(c.digest()).toBe(zlibCrc32(all) >>> 0);
      }),
    );
  });

  it('CRC-32/STM32 equals MPEG-2 over byte-reversed words (documented STM32 behaviour)', () => {
    // Known vector: STM32 CRC of the single word 0x12345678 written as uint32 is 0xDF8A8A2B.
    const word = new Uint8Array(new Uint32Array([0x12345678]).buffer); // little-endian bytes 78 56 34 12
    expect(crc('crc32-stm32', word).toString(16)).toBe('df8a8a2b');
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 64 }).map((a) => a.subarray(0, a.length & ~3)), fc.integer({ min: 0, max: 64 }), (data, split) => {
        const sw = new Uint8Array(data.length);
        for (let i = 0; i < data.length; i += 4) sw.set([data[i + 3], data[i + 2], data[i + 1], data[i]], i);
        const c = new Crc(CRC_SPECS.find((s) => s.id === 'crc32-stm32')!);
        const k = Math.min(split, data.length);
        c.update(data.subarray(0, k)).update(data.subarray(k)); // split mid-word must not matter
        expect(c.digest()).toBe(crc('crc32-mpeg2', sw));
      }),
    );
  });

  it('sums', () => {
    const d = Uint8Array.of(0xff, 0x01, 0x02);
    const by = Object.fromEntries(SUM_SPECS.map((s) => [s.id, s.compute(d)]));
    expect(by).toEqual({ sum8: 0x02, 'sum8-twos': 0xfe, sum16: 0x102, sum32: 0x102, xor8: 0xfc });
  });

  it('crc32 helper', () => {
    expect(crc32(enc('123456789'))).toBe(0xcbf43926);
    expect(createHash('sha256').update('x').digest('hex')).toHaveLength(64); // sanity: node crypto present for CLI
  });
});

describe('format', () => {
  it('hex/addr/size', () => {
    expect(hex(0xab, 2)).toBe('AB');
    expect(addr(0x0800_0000)).toBe('0x08000000');
    expect(addr(0x1_0000_0000)).toBe('0x100000000');
    expect(addrGrouped(0x0800_1234)).toBe('0x0800_1234');
    expect(size(0)).toBe('0 B');
    expect(size(1023)).toBe('1023 B');
    expect(size(763571)).toBe('745.67 KiB');
    expect(size(5 * 1024 * 1024)).toBe('5.00 MiB');
  });

  it('parseAddress (R-VIEW-03)', () => {
    expect(parseAddress('0x8004000')).toEqual({ kind: 'absolute', value: 0x8004000 });
    expect(parseAddress('8004000')).toEqual({ kind: 'absolute', value: 0x8004000 });
    expect(parseAddress('0800_4000')).toEqual({ kind: 'absolute', value: 0x8004000 });
    expect(parseAddress('8004000h')).toEqual({ kind: 'absolute', value: 0x8004000 });
    expect(parseAddress('  0X0800ABCD ')).toEqual({ kind: 'absolute', value: 0x0800abcd });
    expect(parseAddress('#256')).toEqual({ kind: 'absolute', value: 256 });
    expect(parseAddress('1234d')).toEqual({ kind: 'absolute', value: 0x1234d });
    expect(parseAddress('+0x10')).toEqual({ kind: 'relative', delta: 16 });
    expect(parseAddress('-#16')).toEqual({ kind: 'relative', delta: -16 });
    expect(parseAddress('0x08000000+0x200')).toEqual({ kind: 'absolute', value: 0x08000200 });
    expect(parseAddress('0x08000000-#16')).toEqual({ kind: 'absolute', value: 0x07fffff0 });
    expect(parseAddress('')).toBeNull();
    expect(parseAddress('xyz')).toBeNull();
    expect(parseAddress('0x')).toBeNull();
    expect(parseAddress('0x10-0x20')).toBeNull();
    expect(parseAddress('ffffffff')).toEqual({ kind: 'absolute', value: 0xffffffff });
  });
});

describe('search (R-VIEW-07)', () => {
  const img = imageFrom([
    [0x100, [...enc('xxHELLOxxhelloxx'), 0xde, 0xad, 0xbe, 0xef, 0xde, 0xad]],
    [0x200, [0xbe, 0xef]],
  ]);

  it('hex patterns with byte and nibble wildcards', () => {
    expect(findAll(img, parseHexPattern('DE AD')!)).toEqual([0x110, 0x114]);
    expect(findAll(img, parseHexPattern('de??be')!)).toEqual([0x110]);
    expect(findAll(img, parseHexPattern('D? AD')!)).toEqual([0x110, 0x114]);
    expect(findAll(img, parseHexPattern('0xBEEF')!)).toEqual([0x112, 0x200]);
    expect(parseHexPattern('ABC')).toBeNull();
    expect(parseHexPattern('GG')).toBeNull();
  });

  it('matches never span holes', () => {
    expect(findAll(img, parseHexPattern('AD BE EF')!)).toEqual([0x111]);
    expect(findAll(img, parseHexPattern('DE AD BE')!)).toEqual([0x110]); // second DE AD at end of run
  });

  it('text, case sensitive and insensitive', () => {
    expect(findAll(img, textPattern('HELLO'))).toEqual([0x102]);
    expect(findAll(img, textPattern('HELLO', true), 100, true)).toEqual([0x102, 0x109]);
  });

  it('respects max', () => {
    expect(findAll(img, parseHexPattern('78')!, 2).length).toBe(2);
  });

  it('extracts strings', () => {
    const s = extractStrings(imageFrom([[0x10, [...enc('ab\x00v1.4.2\x00'), ...enc('tail')]]]), 4);
    expect(s).toEqual([
      { address: 0x13, text: 'v1.4.2' },
      { address: 0x1a, text: 'tail' },
    ]);
  });
});

describe('inspector (R-VIEW-06)', () => {
  it('interprets LE/BE values and reports short reads as null', () => {
    const img = imageFrom([[0, [0x78, 0x56, 0x34, 0x12, 0, 0, 0x80, 0x3f]]]);
    const rows = Object.fromEntries(inspectAt(img, 0).map((r) => [r.label, r]));
    expect(rows.u32.le).toContain('0x12345678');
    expect(rows.u32.be).toContain('0x78563412');
    expect(rows.u16.le).toContain('0x5678');
    const f = Object.fromEntries(inspectAt(img, 4).map((r) => [r.label, r]));
    expect(f.f32.le).toBe('1');
    expect(f.u64.le).toBeNull();
  });

  it('decodes a plausible Cortex-M vector table', () => {
    const words = [0x2002_0000, 0x0800_0101, 0x0800_0103, 0x0800_0105];
    const bytes = new Uint8Array(new Uint32Array(words).buffer);
    const img = imageFrom([[0x0800_0000, [...bytes, ...new Array(0x200).fill(0)]]]);
    const vt = decodeVectorTable(img, 0x0800_0000)!;
    expect(vt.plausible).toBe(true);
    expect(vt.initialSp).toBe(0x2002_0000);
    expect(vt.reset).toBe(0x0800_0101);
    const notVt = decodeVectorTable(imageFrom([[0, new Array(32).fill(0xff)]]), 0)!;
    expect(notVt.plausible).toBe(false);
  });
});

describe('binary export and stats', () => {
  it('fills holes', () => {
    const img = imageFrom([
      [2, [1]],
      [4, [2]],
    ]);
    expect([...writeBinary(img, 0, 6)]).toEqual([0xff, 0xff, 1, 0xff, 2, 0xff]);
    expect([...writeBinary(img, 3, 5, 0)]).toEqual([0, 2]);
  });

  it('byte stats', () => {
    const s = byteStats(imageFrom([[0, [0, 0xff, 0x41, 0x41]]]));
    expect(s).toMatchObject({ defined: 4, ff: 1, zero: 1, printable: 2 });
    expect(s.entropy).toBeCloseTo(1.5, 5);
  });
});
