/**
 * micro:bit Universal Hex. Oracle: the micro:bit Foundation's own library
 * (@microbit/microbit-universal-hex) writes the files (blocks and sections formats) and
 * separates them; the published fixtures are checked against the single-board files they
 * were built from (fetched by tests/tools/fetch_external.py; skipped when absent).
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createUniversalHex, separateUniversalHex } from '@microbit/microbit-universal-hex';
import { parseIntelHex } from '../../src/core/ihex';
import { writeIntelHex } from '../../src/core/write';
import { arbImageMap, enc, mapToImage, toMap } from './helpers';

const V1 = 0x9900;
const V2 = 0x9903;

describe('Universal Hex: written by the reference library', () => {
  it('extracts each board exactly (blocks and sections, random images)', () => {
    fc.assert(
      fc.property(arbImageMap({ maxAddr: 0x0fff_0000 }), arbImageMap({ maxAddr: 0x0fff_0000 }), fc.boolean(), (m1, m2, blocks) => {
        const h1 = writeIntelHex(mapToImage(m1), { recordSize: 16 });
        const h2 = writeIntelHex(mapToImage(m2), { recordSize: 16 });
        const uh = enc(createUniversalHex([{ hex: h1, boardId: V1 }, { hex: h2, boardId: V2 }], blocks));
        for (const [board, m] of [[V1, m1], [V2, m2]] as const) {
          const r = parseIntelHex(uh, { universalBoard: board });
          expect(r.errorCount).toBe(0);
          expect(r.diagnostics.filter((d) => d.severity !== 'info' && d.code !== 'empty')).toEqual([]);
          expect(r.universal?.board).toBe(board);
          expect(r.universal?.boards.map((b) => b.id)).toEqual([V1, V2]);
          expect(toMap(r.image)).toEqual(m);
        }
        // Default: the first board in the file.
        expect(parseIntelHex(uh).universal?.board).toBe(V1);
      }),
      { numRuns: 60 },
    );
  });

  it('a board that is not in the file loads nothing and says which boards there are', () => {
    const h = writeIntelHex(mapToImage(new Map([[0x100, 1]])));
    const uh = enc(createUniversalHex([{ hex: h, boardId: V1 }]));
    const r = parseIntelHex(uh, { universalBoard: V2 });
    expect(r.image.isEmpty).toBe(true);
    expect(r.diagnostics.map((d) => d.code)).toEqual(['universal-board']);
    expect(r.diagnostics[0].message).toMatch(/0x9900 \(micro:bit V1/);
  });

  it('record types 0B–0E outside a Universal Hex are still unknown types', () => {
    const r = parseIntelHex(enc(':0000000BF5\n:0100000D00F2\n:00000001FF\n'));
    expect(r.diagnostics.filter((d) => d.code === 'record-type')).toHaveLength(2);
    expect(r.image.isEmpty).toBe(true);
    expect(r.universal).toBeNull();
  });
});

const EXT = join(__dirname, '../../test_output/external/universal-hex');
const fx = (n: string) => join(EXT, `microbit-universal-hex__${n}.hex`);
const haveFixtures = existsSync(fx('combined-16-blocks-1-9901-2-9903'));

describe.skipIf(!haveFixtures)('Universal Hex: published fixtures', () => {
  const cases = [
    ['combined-16-blocks-1-9901-2-9903', '1-duck-umbrella-16', '2-ghost-music-16'],
    ['combined-32-sections-1-9901-2-9903', '1-duck-umbrella-32', '2-ghost-music-32'],
  ] as const;
  for (const [combined, one, two] of cases) {
    it(`${combined} = ${one} (0x9901) + ${two} (0x9903)`, () => {
      const uh = new Uint8Array(readFileSync(fx(combined)));
      for (const [board, single] of [[0x9901, one], [0x9903, two]] as const) {
        const r = parseIntelHex(uh, { universalBoard: board });
        expect(r.errorCount).toBe(0);
        expect(r.warningCount).toBe(0);
        const expected = toMap(parseIntelHex(new Uint8Array(readFileSync(fx(single)))).image);
        expect(toMap(r.image)).toEqual(expected);
        // Second oracle: the reference library's own separation of the file.
        const ref = separateUniversalHex(new TextDecoder().decode(uh)).find((h) => h.boardId === board)!;
        expect(toMap(r.image)).toEqual(toMap(parseIntelHex(enc(ref.hex)).image));
      }
    });
  }
});
