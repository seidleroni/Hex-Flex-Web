import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { parseIntelHex } from '../../src/core/ihex';
import { parseFirmware } from '../../src/core/parse';
import { ParseError } from '../../src/core/diagnostics';
import { writeIntelHex } from '../../src/core/write';
import { EOF, arbImageMap, ela, enc, esa, hexFile, mapToImage, rec, toMap } from './helpers';

function errorOf(src: string | Uint8Array) {
  try {
    parseIntelHex(typeof src === 'string' ? enc(src) : src);
  } catch (e) {
    expect(e).toBeInstanceOf(ParseError);
    return (e as ParseError).diagnostic;
  }
  throw new Error('expected a ParseError');
}

describe('Intel HEX: records and addressing (R-PARSE-01/02)', () => {
  it('parses data at 16-bit addresses with no extended records (I8HEX)', () => {
    const r = parseIntelHex(hexFile(rec(0, 0x1234, [0xde, 0xad]), EOF));
    expect(toMap(r.image)).toEqual(new Map([
      [0x1234, 0xde],
      [0x1235, 0xad],
    ]));
    expect(r.errorCount).toBe(0);
    expect(r.warningCount).toBe(0);
    expect(r.sawEof).toBe(true);
    expect(r.records).toMatchObject({ total: 2, data: 1, byType: { '00': 1, '01': 1 }, minDataLength: 2, maxDataLength: 2 });
  });

  it('applies Extended Linear Address (04) including addresses ≥ 0x80000000', () => {
    const r = parseIntelHex(hexFile(ela(0x0800), rec(0, 0x0010, [1]), ela(0x9000), rec(0, 0xfffe, [2, 3]), EOF));
    expect(r.image.get(0x0800_0010)).toBe(1);
    expect(r.image.get(0x9000_fffe)).toBe(2);
    expect(r.image.get(0x9000_ffff)).toBe(3);
    expect(r.image.end).toBe(0x9001_0000);
  });

  it('linear addressing does NOT wrap at 64 KiB: a record crossing 0xFFFF continues into the next 64 KiB', () => {
    const r = parseIntelHex(hexFile(ela(0x0800), rec(0, 0xfffe, [1, 2, 3, 4]), EOF));
    expect(r.image.get(0x0800_fffe)).toBe(1);
    expect(r.image.get(0x0801_0001)).toBe(4);
    expect(r.warningCount).toBe(0);
  });

  it('linear addressing wraps at 4 GiB with a warning', () => {
    const r = parseIntelHex(hexFile(ela(0xffff), rec(0, 0xfffe, [1, 2, 3]), EOF));
    expect(r.image.get(0xffff_fffe)).toBe(1);
    expect(r.image.get(0xffff_ffff)).toBe(2);
    expect(r.image.get(0)).toBe(3);
    expect(r.diagnostics.map((d) => d.code)).toContain('address-wrap');
  });

  it('applies Extended Segment Address (02): base = segment × 16', () => {
    const r = parseIntelHex(hexFile(esa(0x1000), rec(0, 0x0004, [7, 8]), EOF));
    expect(r.image.get(0x10004)).toBe(7);
    expect(r.image.get(0x10005)).toBe(8);
  });

  it('segment addressing wraps the offset within the 64 KiB segment (spec), with a warning', () => {
    const r = parseIntelHex(hexFile(esa(0x1000), rec(0, 0xfffe, [1, 2, 3, 4]), EOF));
    expect(r.image.get(0x1fffe)).toBe(1);
    expect(r.image.get(0x1ffff)).toBe(2);
    expect(r.image.get(0x10000)).toBe(3);
    expect(r.image.get(0x10001)).toBe(4);
    expect(r.image.get(0x20000)).toBe(-1);
    const w = r.diagnostics.find((d) => d.code === 'address-wrap')!;
    expect(w.line).toBe(2);
  });

  it('a later 04 replaces an earlier 02 base and vice versa', () => {
    const r = parseIntelHex(hexFile(esa(0x1000), rec(0, 0, [1]), ela(0x0002), rec(0, 0, [2]), esa(0x0001), rec(0, 0, [3]), EOF));
    expect(r.image.get(0x10000)).toBe(1);
    expect(r.image.get(0x20000)).toBe(2);
    expect(r.image.get(0x10)).toBe(3);
  });

  it('captures Start Linear Address (05) and Start Segment Address (03)', () => {
    expect(parseIntelHex(hexFile(rec(0, 0, [1]), rec(5, 0, [0x08, 0x00, 0xd4, 0x69]), EOF)).start).toEqual({ kind: 'linear', address: 0x0800_d469 });
    expect(parseIntelHex(hexFile(rec(0, 0, [1]), rec(5, 0, [0xff, 0xff, 0xff, 0xff]), EOF)).start).toEqual({ kind: 'linear', address: 0xffff_ffff });
    expect(parseIntelHex(hexFile(rec(0, 0, [1]), rec(3, 0, [0x12, 0x34, 0x56, 0x78]), EOF)).start).toEqual({ kind: 'segment', cs: 0x1234, ip: 0x5678 });
  });

  it('warns on duplicate start records and keeps the last', () => {
    const r = parseIntelHex(hexFile(rec(5, 0, [0, 0, 0, 1]), rec(5, 0, [0, 0, 0, 2]), rec(0, 0, [1]), EOF));
    expect(r.start).toEqual({ kind: 'linear', address: 2 });
    expect(r.diagnostics.map((d) => d.code)).toEqual(['duplicate-start']);
  });

  it('accepts zero-length data records', () => {
    const r = parseIntelHex(hexFile(rec(0, 0x10, []), rec(0, 0x20, [1]), EOF));
    expect(r.image.size).toBe(1);
    expect(r.records.minDataLength).toBe(0);
  });

  it('accepts 255-byte data records', () => {
    const data = Array.from({ length: 255 }, (_, i) => i);
    const r = parseIntelHex(hexFile(rec(0, 0, data), EOF));
    expect([...r.image.slice(0, 300)]).toEqual(data);
  });
});

describe('Intel HEX: text tolerance (R-PARSE-03)', () => {
  const body = [ela(0x0800), rec(0, 0, [0xab, 0xcd]), EOF];
  const expected = new Map([
    [0x0800_0000, 0xab],
    [0x0800_0001, 0xcd],
  ]);
  for (const [name, eol] of [
    ['LF', '\n'],
    ['CRLF', '\r\n'],
    ['CR', '\r'],
  ] as const) {
    it(`accepts ${name} line endings and reports them`, () => {
      const r = parseIntelHex(enc(body.join(eol) + eol));
      expect(toMap(r.image)).toEqual(expected);
      expect(r.lineEnding).toBe(name);
      expect(r.lines).toBe(3);
    });
  }

  it('reports mixed line endings', () => {
    expect(parseIntelHex(enc(body[0] + '\r\n' + body[1] + '\n' + body[2])).lineEnding).toBe('mixed');
  });

  it('accepts a UTF-8 BOM, blank lines, indentation, trailing whitespace, lowercase hex, no final newline', () => {
    const src = '﻿\n\n  ' + body[0].toLowerCase() + '   \t\n\n' + body[1] + ' \n' + body[2];
    const r = parseIntelHex(enc(src));
    expect(toMap(r.image)).toEqual(expected);
    expect(r.diagnostics).toEqual([]);
  });

  it('ignores a trailing Ctrl-Z', () => {
    const r = parseIntelHex(enc(body.join('\r\n') + '\r\n\x1a'));
    expect(r.diagnostics).toEqual([]);
  });

  it('counts lines correctly for error positions after blank lines and CRLF', () => {
    const d = errorOf('\r\n\r\n' + rec(0, 0, [1]) + '\r\n:0000000AFF\r\n');
    expect(d.line).toBe(4);
  });
});

describe('Intel HEX: fatal errors with line/column (R-PARSE-04/05)', () => {
  it('checksum mismatch names the stored and expected checksum and points at it', () => {
    const good = rec(0, 0x0010, [1, 2, 3]);
    const bad = good.slice(0, -2) + '00';
    const d = errorOf(hexFile(ela(0), bad, EOF));
    expect(d.code).toBe('checksum');
    expect(d.line).toBe(2);
    expect(d.column).toBe(bad.length - 1);
    expect(d.message).toContain('0x00');
    expect(d.message).toContain('0x' + good.slice(-2));
  });

  it('non-hex digit points at the bad character', () => {
    const d = errorOf(hexFile(':0200000G01FC'.replace('0G', '0G'), EOF));
    expect(d.code).toBe('hex-digit');
    expect(d.column).toBe(9);
    expect(d.message).toContain("'G'");
  });

  it('byte count disagreeing with record length', () => {
    const d = errorOf(hexFile(':0300000001020F', EOF)); // says 3 bytes, carries 2 + checksum
    expect(d.code).toBe('length-mismatch');
    expect(d.column).toBe(2);
  });

  it('record shorter than the header', () => {
    expect(errorOf(hexFile(':0000', EOF)).code).toBe('too-short');
    expect(errorOf(hexFile(':', EOF)).code).toBe('too-short');
  });

  it('odd number of digits', () => {
    expect(errorOf(hexFile(':00000001FF0', EOF)).code).toBe('odd-digits');
  });

  it("line that does not start with ':'", () => {
    const d = errorOf(hexFile(rec(0, 0, [1]), 'hello', EOF));
    expect(d.code).toBe('start-code');
    expect(d.line).toBe(2);
    expect(d.column).toBe(1);
  });

  it('record-length errors for typed records', () => {
    expect(errorOf(hexFile(rec(4, 0, [8]), EOF)).code).toBe('record-length');
    expect(errorOf(hexFile(rec(2, 0, [1, 2, 3]), EOF)).code).toBe('record-length');
    expect(errorOf(hexFile(rec(5, 0, [1, 2]), EOF)).code).toBe('record-length');
    expect(errorOf(hexFile(rec(3, 0, [1, 2, 3, 4, 5]), EOF)).code).toBe('record-length');
    expect(errorOf(hexFile(rec(0, 0, [1]), rec(1, 0, [0]))).code).toBe('record-length');
  });

  it('identifies foreign files instead of complaining about colons', () => {
    expect(errorOf(enc('S00600004844521B\n')).message).toMatch(/S-record/);
    expect(errorOf(Uint8Array.of(0x7f, 0x45, 0x4c, 0x46, 1, 1, 1, 0)).message).toMatch(/ELF/);
    expect(errorOf(enc('%PDF-1.7\n')).message).toMatch(/PDF/);
    expect(errorOf(Uint8Array.of(0x00, 0x20, 0x00, 0x20, 0x01, 0x02)).code).toBe('binary');
  });
});

describe('Intel HEX: warnings (R-PARSE-05/06)', () => {
  it('non-zero address field on 04/02/05/01 is a warning', () => {
    const r = parseIntelHex(hexFile(rec(4, 0x1234, [0, 1]), rec(0, 0, [1]), rec(1, 0x0001)));
    expect(r.diagnostics.filter((d) => d.code === 'address-field').length).toBe(2);
    expect(r.image.get(0x10000)).toBe(1);
  });

  it('missing EOF is a warning', () => {
    const r = parseIntelHex(hexFile(rec(0, 0, [1])));
    expect(r.sawEof).toBe(false);
    expect(r.diagnostics.map((d) => d.code)).toEqual(['no-eof']);
  });

  it('content after EOF is ignored with one warning', () => {
    const r = parseIntelHex(hexFile(rec(0, 0, [1]), EOF, rec(0, 1, [2]), 'garbage'));
    expect(r.image.size).toBe(1);
    expect(r.diagnostics.map((d) => [d.code, d.line])).toEqual([['after-eof', 3]]);
  });

  it('unknown record types are skipped with a warning', () => {
    const r = parseIntelHex(hexFile(rec(0x06, 0, [1, 2]), rec(0, 0, [1]), EOF));
    expect(r.image.size).toBe(1);
    expect(r.diagnostics[0]).toMatchObject({ code: 'record-type', line: 1, column: 8 });
  });

  it('overlapping data: later wins, one folded warning per contiguous overlap, values-differ flag', () => {
    const r = parseIntelHex(
      hexFile(rec(0, 0x00, [1, 2, 3, 4]), rec(0, 0x04, [5, 6, 7, 8]), rec(0, 0x02, [3, 4]), rec(0, 0x04, [9, 9]), rec(0, 0x100, [1]), EOF),
    );
    expect([...r.image.slice(0, 8)]).toEqual([1, 2, 3, 4, 9, 9, 7, 8]);
    const ov = r.diagnostics.filter((d) => d.code === 'overlap');
    expect(ov.length).toBe(2); // same-value overlap (0x02-0x03) then differing overlap (0x04-0x05)
    expect(ov[0]).toMatchObject({ address: 2, endAddress: 4, line: 3 });
    expect(ov[0].message).toMatch(/same values/);
    expect(ov[1]).toMatchObject({ address: 4, endAddress: 6, line: 4 });
    expect(ov[1].message).toMatch(/different values/);
    expect(r.overlapBytes).toBe(4);
  });

  it('a file concatenated twice yields a single folded overlap warning', () => {
    const body = [ela(0x0800), ...Array.from({ length: 50 }, (_, i) => rec(0, i * 16, Array(16).fill(i)))];
    const r = parseIntelHex(hexFile(...body, ...body, EOF));
    const ov = r.diagnostics.filter((d) => d.code === 'overlap');
    expect(ov.length).toBe(1);
    expect(ov[0]).toMatchObject({ address: 0x0800_0000, endAddress: 0x0800_0000 + 800 });
  });

  it('empty file and EOF-only file report "empty"', () => {
    expect(parseIntelHex(enc('')).diagnostics.map((d) => d.code)).toEqual(['empty']);
    expect(parseIntelHex(enc(EOF + '\n')).diagnostics.map((d) => d.message)).toEqual(['The file contains no data records.']);
  });
});

describe('Intel HEX: lenient mode (R-PARSE-08)', () => {
  it('collects errors, keeps good records, and still applies data with bad checksums', () => {
    const bad = rec(0, 0x10, [0xaa]).slice(0, -2) + '00';
    const r = parseIntelHex(hexFile(rec(0, 0, [1]), bad, 'junk', ':0Z', rec(0, 0x20, [2]), EOF), { lenient: true });
    expect(r.errorCount).toBe(3);
    expect(r.diagnostics.map((d) => [d.code, d.line])).toEqual([
      ['checksum', 2],
      ['start-code', 3],
      ['hex-digit', 4],
    ]);
    expect(r.image.get(0)).toBe(1);
    expect(r.image.get(0x10)).toBe(0xaa);
    expect(r.image.get(0x20)).toBe(2);
  });

  it('caps stored diagnostics but keeps counting', () => {
    const lines = Array.from({ length: 50 }, () => 'x');
    const r = parseIntelHex(hexFile(...lines, EOF), { lenient: true, maxDiagnostics: 10 });
    expect(r.errorCount).toBe(50);
    expect(r.diagnostics.length).toBe(11);
    expect(r.diagnostics[10].code).toBe('truncated');
  });
});

describe('Intel HEX: round trip properties', () => {
  it('write → parse reproduces any image (random record size, addressing, EOL, case)', () => {
    fc.assert(
      fc.property(
        arbImageMap(),
        fc.integer({ min: 1, max: 255 }),
        fc.constantFrom('\n', '\r\n', '\r'),
        fc.boolean(),
        (m, recordSize, eol, lowercase) => {
          const img = mapToImage(m);
          const text = writeIntelHex(img, { recordSize, eol, lowercase });
          const r = parseIntelHex(enc(text));
          expect(r.errorCount).toBe(0);
          expect(r.diagnostics.filter((d) => d.code !== 'empty')).toEqual([]);
          expect(toMap(r.image)).toEqual(m);
        },
      ),
      { numRuns: 150 },
    );
  });

  it('segment-addressed output (below 1 MiB) round trips', () => {
    fc.assert(
      fc.property(arbImageMap({ maxAddr: 0xe0000 }), (m) => {
        for (const k of [...m.keys()]) if (k >= 0x100000) m.delete(k);
        const img = mapToImage(m);
        const r = parseIntelHex(enc(writeIntelHex(img, { segmentAddressing: true, recordSize: 37 })));
        expect(toMap(r.image)).toEqual(m);
      }),
      { numRuns: 100 },
    );
  });

  it('mutation fuzz: changing one hex digit of a record is always caught at that line', () => {
    const img = mapToImage(new Map(Array.from({ length: 200 }, (_, i) => [0x0800_0000 + i * 3, i & 0xff] as [number, number])));
    const lines = writeIntelHex(img, { recordSize: 16 }).trimEnd().split('\n');
    fc.assert(
      fc.property(fc.integer({ min: 0, max: lines.length - 1 }), fc.nat(), fc.integer({ min: 1, max: 15 }), (li, pos, delta) => {
        const line = lines[li];
        const p = 1 + (pos % (line.length - 1));
        const digit = parseInt(line[p], 16);
        const mutated = line.slice(0, p) + ((digit + delta) & 15).toString(16).toUpperCase() + line.slice(p + 1);
        const src = enc([...lines.slice(0, li), mutated, ...lines.slice(li + 1)].join('\n'));
        let caught: ParseError | null = null;
        try {
          parseIntelHex(src);
        } catch (e) {
          caught = e as ParseError;
        }
        expect(caught).not.toBeNull();
        expect(caught!.diagnostic.line).toBe(li + 1);
      }),
      { numRuns: 300 },
    );
  });

  it('random bytes never hang or throw anything but ParseError', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 400 }), fc.boolean(), (buf, lenient) => {
        try {
          parseFirmware(buf, { lenient });
        } catch (e) {
          expect(e).toBeInstanceOf(ParseError);
        }
      }),
      { numRuns: 500 },
    );
  });

  it('random record-shaped text never throws anything but ParseError', () => {
    const recordish = fc.stringMatching(/^:[0-9A-Fa-fG ]{0,40}$/);
    fc.assert(
      fc.property(fc.array(recordish, { maxLength: 20 }), fc.boolean(), (lines, lenient) => {
        try {
          parseIntelHex(enc(lines.join('\n')), { lenient });
        } catch (e) {
          expect(e).toBeInstanceOf(ParseError);
        }
      }),
      { numRuns: 500 },
    );
  });
});
