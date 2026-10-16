/**
 * Checks every file of the generated corpus (tests/tools/gen_corpus.py) against the
 * expectations the generator recorded. Skipped when the corpus has not been generated.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseFirmware } from '../../src/core/parse';
import { ParseError } from '../../src/core/diagnostics';

const DIR = join(__dirname, '../../test_output/corpus');
const MANIFEST = join(DIR, 'manifest.json');

interface Entry {
  file: string;
  expect: {
    fatal?: string;
    line?: number;
    column?: number;
    codes?: string[];
    size?: number;
    start?: unknown;
    bytes?: Record<string, number>;
  };
}

const entries: Entry[] = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, 'utf8')) : [];

describe.skipIf(!entries.length)('generated corpus', () => {
  for (const { file, expect: exp } of entries) {
    if (file.startsWith('stress/')) continue; // covered by the perf harness
    it(file, () => {
      const buf = new Uint8Array(readFileSync(join(DIR, file)));
      if (exp.fatal) {
        let err: ParseError | null = null;
        try {
          parseFirmware(buf);
        } catch (e) {
          err = e as ParseError;
        }
        expect(err, 'expected a fatal error').toBeInstanceOf(ParseError);
        expect(err!.diagnostic.code).toBe(exp.fatal);
        if (exp.line) expect(err!.diagnostic.line).toBe(exp.line);
        if (exp.column) expect(err!.diagnostic.column).toBe(exp.column);
        // Lenient mode never throws for record-level problems.
        if (!['binary', 'not-hex'].includes(exp.fatal)) expect(() => parseFirmware(buf, { lenient: true })).not.toThrow();
        return;
      }
      const r = parseFirmware(buf);
      expect(r.errorCount).toBe(0);
      const codes = [...new Set(r.diagnostics.map((d) => d.code))].sort();
      expect(codes).toEqual([...(exp.codes ?? [])].sort());
      if (exp.size !== undefined) expect(r.image.size).toBe(exp.size);
      if (exp.start !== undefined) expect(r.start).toEqual(exp.start);
      for (const [a, v] of Object.entries(exp.bytes ?? {})) expect(r.image.get(parseInt(a, 16)), `byte at 0x${a}`).toBe(v);
    });
  }
});
