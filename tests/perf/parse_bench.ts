/** Core microbenchmark: parse + post-parse analysis per stage (median of 8). Usage: npm run bench:core -- <files…> */
import { readFileSync } from 'node:fs';
import { parseFirmware } from '../../src/core/parse';
import { byteStats, computeBlocks, computePayload } from '../../src/core/analyze';
import { Crc, CRC_SPECS } from '../../src/core/checksum';
for (const f of process.argv.slice(2)) {
  const buf = new Uint8Array(readFileSync(f));
  const t: Record<string, number[]> = { parse: [], blocks: [], payload: [], stats: [], crc: [], runCount: [] };
  for (let i = 0; i < 8; i++) {
    let t0 = performance.now();
    const r = parseFirmware(buf);
    t.parse.push(performance.now() - t0);
    t0 = performance.now(); computeBlocks(r.image); t.blocks.push(performance.now() - t0);
    t0 = performance.now(); computePayload(r.image); t.payload.push(performance.now() - t0);
    t0 = performance.now(); byteStats(r.image); t.stats.push(performance.now() - t0);
    t0 = performance.now(); const c = new Crc(CRC_SPECS[0]); for (const run of r.image.runs()) c.update(run.bytes); c.digest(); t.crc.push(performance.now() - t0);
    t0 = performance.now(); void r.image.runCount; t.runCount.push(performance.now() - t0);
  }
  const med = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1].toFixed(1);
  console.log(f.split(/[\/]/).pop(), (buf.length / 1048576).toFixed(1) + 'MB', Object.entries(t).map(([k, v]) => `${k} ${med(v)}`).join('  '));
}
