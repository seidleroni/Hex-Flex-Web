import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { parseSrec } from '../../src/core/srec';
import { detectFormat, parseFirmware } from '../../src/core/parse';
import { ParseError } from '../../src/core/diagnostics';
import { writeSrec } from '../../src/core/write';
import { arbImageMap, enc, mapToImage, toMap } from './helpers';

// Classic examples from the S-record literature (Wikipedia "SREC (file format)").
const WIKI = [
  'S00F000068656C6C6F202020202000003C',
  'S11F00007C0802A6900100049421FFF07C6C1B787C8C23783C6000003863000026',
  'S11F001C4BFFFFE5398000007D83637880010014382100107C0803A64E800020E9',
  'S111003848656C6C6F20776F726C642E0A0042',
  'S5030003F9',
  'S9030000FC',
].join('\n');

describe('S-records', () => {
  it('parses the canonical example', () => {
    const r = parseSrec(enc(WIKI));
    expect(r.errorCount).toBe(0);
    expect(r.diagnostics).toEqual([]);
    expect(r.header).toBe('hello     ');
    expect(r.image.start).toBe(0);
    expect(r.image.size).toBe(28 + 28 + 14);
    expect(r.image.get(0x38)).toBe(0x48);
    expect(r.start).toEqual({ kind: 'linear', address: 0 });
    expect(r.records.byType).toEqual({ S0: 1, S1: 3, S5: 1, S9: 1 });
  });

  it('detects the format automatically', () => {
    expect(detectFormat(enc(WIKI))).toBe('srec');
    expect(detectFormat(enc('\n  :00000001FF'))).toBe('ihex');
    expect(parseFirmware(enc(WIKI)).format).toBe('srec');
  });

  it('S3 data with 32-bit addresses and S7 start', () => {
    const img = mapToImage(new Map([[0x0800_0000, 0x11], [0x0800_0001, 0x22]]));
    const text = writeSrec(img, { start: 0x0800_0101 });
    expect(text).toMatch(/^S3/m);
    const r = parseSrec(enc(text));
    expect(toMap(r.image)).toEqual(toMap(img));
    expect(r.start).toEqual({ kind: 'linear', address: 0x0800_0101 });
  });

  it('checksum error names expected value', () => {
    const bad = WIKI.replace('S5030003F9', 'S5030003F8');
    try {
      parseSrec(enc(bad));
      throw new Error('no error');
    } catch (e) {
      const d = (e as ParseError).diagnostic;
      expect(d.code).toBe('checksum');
      expect(d.line).toBe(5);
      expect(d.message).toContain('0xF9');
    }
  });

  it('warns when the S5 count disagrees', () => {
    const r = parseSrec(enc(WIKI.replace('S5030003F9', 'S5030004F8')));
    expect(r.diagnostics.map((d) => d.code)).toEqual(['record-count']);
  });

  it('warns when the termination record is missing', () => {
    const r = parseSrec(enc(WIKI.split('\n').slice(0, 5).join('\n')));
    expect(r.diagnostics.map((d) => d.code)).toEqual(['no-eof']);
  });

  it('rejects Intel HEX given to the S-record parser with a helpful message', () => {
    expect(() => parseSrec(enc(':00000001FF'))).toThrow(/Intel HEX/);
  });

  it('round trips any image with every address width', () => {
    fc.assert(
      fc.property(arbImageMap(), fc.integer({ min: 1, max: 64 }), (m, recordSize) => {
        const img = mapToImage(m);
        const r = parseSrec(enc(writeSrec(img, { recordSize, header: 'test' })));
        expect(r.errorCount).toBe(0);
        expect(toMap(r.image)).toEqual(m);
        expect(r.diagnostics.filter((d) => d.code !== 'empty')).toEqual([]);
      }),
      { numRuns: 120 },
    );
  });
});
