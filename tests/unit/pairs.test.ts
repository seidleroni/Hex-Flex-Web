/**
 * Ground-truth firmware pairs (tests/tools/build_arm_pairs.py — real gcc builds;
 * tests/tools/gen_pairs.py — synthetic non-ARM families). The invariant: every
 * intentional change is shown as a real change — in a region that is visible by default
 * (not moved / fix-up / padding) and at a byte that is not muted as moved content.
 * Skipped when the pairs have not been generated.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseFirmware } from '../../src/core/parse';
import { diffImages, regionAtOrAfter } from '../../src/core/diff';
import { classifyRegions, detectArch, isMovedByte } from '../../src/core/classify';

const DIR = join(__dirname, '../../test_output/pairs');
const pairs = existsSync(DIR) ? readdirSync(DIR).filter((d) => existsSync(join(DIR, d, 'truth.json'))) : [];
const VISIBLE = new Set(['edit', 'text', 'added', 'removed']);

describe.skipIf(!pairs.length)('ground-truth pairs: real changes are never hidden', () => {
  for (const name of pairs) {
    it(name, () => {
      const A = parseFirmware(new Uint8Array(readFileSync(join(DIR, name, 'a.hex')))).image;
      const B = parseFirmware(new Uint8Array(readFileSync(join(DIR, name, 'b.hex')))).image;
      const truth = JSON.parse(readFileSync(join(DIR, name, 'truth.json'), 'utf8')) as {
        changes: Array<{ symbol: string; start: number; end: number }>;
      };
      const arch = detectArch(A, B);
      expect(arch).toBe(name.startsWith('gcc-cortex') ? 'cortex-m' : 'generic');
      const d = diffImages(A, B);
      const infos = classifyRegions(A, B, d.regions);

      const shownAsReal = (x: number) => {
        const i = regionAtOrAfter(d.regions, x);
        const r = d.regions[i];
        if (!r || r.start > x) return false;
        const info = infos[i];
        return VISIBLE.has(info.cls) && A.get(x) !== B.get(x) && !isMovedByte(A, B, x, info);
      };
      for (const c of truth.changes) {
        let ok = false;
        for (let x = c.start; x < c.end && !ok; x++) ok = shownAsReal(x);
        expect(ok, `${c.symbol} @ 0x${c.start.toString(16)} is shown as a real change`).toBe(true);
      }

      // Noise budget: bytes shown as real changes outside the truth ranges.
      let noise = 0;
      let truthBytes = 0;
      for (const c of truth.changes) truthBytes += c.end - c.start;
      const inTruth = (x: number) => truth.changes.some((c) => x >= c.start && x < c.end);
      for (const r of d.regions) for (let x = r.start; x < r.end; x++) if (!inTruth(x) && shownAsReal(x)) noise++;
      console.log(`${name.padEnd(22)} arch=${arch} regions=${d.regions.length} truth=${truthBytes} B noise=${noise} B`);
    });
  }
});
