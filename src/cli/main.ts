/**
 * hexflex — command-line front end to the same core the web app uses.
 *
 *   hexflex info  <file> [--json] [--lenient]
 *   hexflex diff  <a> <b> [--json] [--pad FF] [--gap 16] [--only edit,text] [--flash auto|<preset>]
 *   hexflex dump  <file> [--from ADDR] [--to ADDR]
 *   hexflex convert <file> --to ihex|srec|bin [--fill FF] [--out PATH]
 *   hexflex crc   <file> [--algo crc32] [--from ADDR] [--to ADDR] [--fill FF]
 *
 * Every command: --all reads past EOF records (concatenated files); --board ID picks the
 * image of a micro:bit Universal Hex (hex board ID, e.g. 9903; default: the first).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { createHash } from 'node:crypto';
import { parseFirmware, type ParseResult } from '../core/parse';
import { ParseError } from '../core/diagnostics';
import { computeBlocks, computePayload, byteStats } from '../core/analyze';
import { diffImages, KIND_NAMES } from '../core/diff';
import { archNote, classCounts, classifyRegions, detectArch } from '../core/classify';
import { FLASH_LAYOUTS, sectorChanges, sectorsOf, suggestLayout } from '../core/flash';
import { CRC_SPECS, Crc, crc32 } from '../core/checksum';
import { addr, hex, int, parseAddress, size } from '../core/format';
import { writeBinary, writeIntelHex, writeSrec } from '../core/write';
import type { MemoryImage } from '../core/image';

const MAX_BINARY_SPAN = 64 * 1024 * 1024;

interface Args {
  _: string[];
  flags: Record<string, string | true>;
}

const BOOLEAN_FLAGS = new Set(['json', 'lenient', 'all']);

function parseArgs(argv: string[]): Args {
  const out: Args = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (!BOOLEAN_FLAGS.has(key) && next !== undefined && !next.startsWith('--')) {
        out.flags[key] = next;
        i++;
      } else out.flags[key] = true;
    } else out._.push(a);
  }
  return out;
}

function sha256(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

let includeAfterEof = false;
let universalBoard: number | undefined;

function load(path: string, lenient: boolean): ParseResult {
  return parseFirmware(new Uint8Array(readFileSync(path)), { lenient, includeAfterEof, universalBoard });
}

function num(v: string | true | undefined, fallback: number): number {
  if (v === undefined || v === true) return fallback;
  const p = parseAddress(v);
  if (!p || p.kind !== 'absolute') throw new Error(`Bad number: ${v}`);
  return p.value;
}

function infoJson(path: string, r: ParseResult, raw: Uint8Array) {
  const img = r.image;
  const stats = byteStats(img);
  const span = img.end - img.start;
  return {
    file: basename(path),
    format: r.format,
    file_size: raw.length,
    file_sha256: sha256(raw),
    lines: r.lines,
    line_ending: r.lineEnding,
    records: r.records,
    saw_eof: r.sawEof,
    start: r.start,
    header: r.header,
    min_address: img.isEmpty ? null : img.start,
    max_address: img.isEmpty ? null : img.end - 1,
    defined_bytes: img.size,
    ff_bytes: stats.ff,
    entropy: Number(stats.entropy.toFixed(4)),
    image_crc32: crc32(img.concat()),
    runs: [...img.runs()].map((x) => ({ start: x.start, length: x.bytes.length, sha256: sha256(x.bytes) })),
    blocks: computeBlocks(img).map((b) => ({ start: b.start, end: b.end, defined: b.defined })),
    payload: computePayload(img).map((b) => ({ start: b.start, end: b.end, defined: b.defined })),
    binary_fill00_sha256: !img.isEmpty && span <= MAX_BINARY_SPAN ? sha256(writeBinary(img, img.start, img.end, 0)) : null,
    overlap_bytes: r.overlapBytes,
    universal: r.universal,
    errors: r.errorCount,
    warnings: r.warningCount,
    diagnostics: r.diagnostics,
  };
}

function printInfo(path: string, r: ParseResult, raw: Uint8Array): void {
  const j = infoJson(path, r, raw);
  const img = r.image;
  const lines = [
    `${j.file}  (${r.format === 'ihex' ? 'Intel HEX' : 'S-record'}, ${size(raw.length)}, ${int(r.lines)} lines, ${r.lineEnding})`,
    `  range      ${img.isEmpty ? '—' : `${addr(img.start)} – ${addr(img.end - 1)}`}`,
    `  data       ${int(img.size)} bytes (${size(img.size)}), ${int(img.runCount)} runs, ${j.blocks.length} blocks`,
    `  start      ${r.start ? (r.start.kind === 'linear' ? addr(r.start.address) : `${hex(r.start.cs, 4)}:${hex(r.start.ip, 4)}`) : '—'}`,
    `  crc32      0x${hex(j.image_crc32, 8)} (image, address order)`,
    `  sha256     ${j.file_sha256} (file)`,
    '  blocks',
    ...j.blocks.map((b) => `    ${addr(b.start)} – ${addr(b.end - 1)}  ${size(b.defined).padStart(12)}`),
  ];
  if (r.diagnostics.length) {
    lines.push('  diagnostics');
    for (const d of r.diagnostics) lines.push(`    ${d.severity.padEnd(7)} ${d.line ? `line ${d.line}: ` : ''}${d.message}`);
  }
  console.log(lines.join('\n'));
}

function cmdDiff(a: string, b: string, flags: Args['flags']): void {
  const ra = load(a, !!flags.lenient);
  const rb = load(b, !!flags.lenient);
  const pad = flags.pad && flags.pad !== true ? parseInt(flags.pad, 16) : null;
  const d = diffImages(ra.image, rb.image, { pad, regionGap: num(flags.gap, 16) });
  const arch = detectArch(ra.image, rb.image);
  const infos = classifyRegions(ra.image, rb.image, d.regions, { arch });
  const layout =
    flags.flash === 'auto' || flags.flash === true ? suggestLayout(ra.image) : typeof flags.flash === 'string' ? (FLASH_LAYOUTS.find((l) => l.id === flags.flash) ?? null) : null;
  const sectors = layout ? sectorsOf(layout) : [];
  const sc = layout ? sectorChanges(d.spans, sectors) : null;
  if (flags.json) {
    console.log(
      JSON.stringify(
        {
          a: basename(a),
          b: basename(b),
          stats: d.stats,
          regions: d.regions.map((r, i) => ({ ...r, ...infos[i] })),
          classes: classCounts(infos),
          arch,
          flash: layout
            ? { layout: layout.id, changed: sectors.map((s, i) => ({ bank: s.bank, index: s.index, start: s.start, end: s.end, changed: sc!.changed[i] })).filter((x) => x.changed), outside: sc!.outside }
            : null,
          spans: Array.from({ length: d.spans.length }, (_, i) => [d.spans.starts[i], d.spans.ends[i], KIND_NAMES[d.spans.kinds[i]]]),
          start_a: ra.start,
          start_b: rb.start,
        },
        null,
        1,
      ),
    );
    return;
  }
  const s = d.stats;
  console.log(`${basename(a)} → ${basename(b)}`);
  console.log(`  modified ${int(s.modified)}  added ${int(s.added)}  removed ${int(s.removed)}  same ${int(s.same)}  regions ${d.regions.length}`);
  if (layout && sc) {
    const hit = sectors.map((s, i) => ({ s, n: sc.changed[i] })).filter((x) => x.n);
    console.log(`  flash    ${layout.name}: ${hit.length} of ${sectors.length} sectors change` + (sc.outside ? `, ${int(sc.outside)} changed bytes outside the map` : ''));
    for (const { s, n } of hit) console.log(`           ${s.bank} sector ${s.index}  ${addr(s.start)} – ${addr(s.end - 1)}  ${int(n)} bytes`);
  }
  const cc = classCounts(infos);
  console.log(`  arch     ${archNote(arch)}`);
  console.log('  classes  ' + Object.entries(cc).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join('  '));
  const only = typeof flags.only === 'string' ? flags.only.split(',') : null;
  let shown = 0;
  for (const r of d.regions) {
    const info = infos[r.index];
    if (only && !only.includes(info.cls)) continue;
    if (shown++ >= 200) break;
    const note =
      info.cls === 'moved' ? `shift ${info.shift! > 0 ? '+' : ''}${info.shift}` : info.cls === 'fixup' ? `delta ${info.delta! > 0 ? '+' : ''}0x${Math.abs(info.delta!).toString(16)}` : info.cls === 'text' ? `"${info.a}" → "${info.b}"` : '';
    console.log(`  #${r.index + 1}  ${addr(r.start)} – ${addr(r.end - 1)}  ~${r.modified} +${r.added} -${r.removed}  ${info.cls.padEnd(7)} ${note}`);
  }
  if (d.regions.length > 200) console.log(`  … ${d.regions.length - 200} more`);
}

function cmdDump(img: MemoryImage, from: number, to: number): void {
  const out: string[] = [];
  for (let row = Math.floor(from / 16) * 16; row < to; row += 16) {
    let any = false;
    let h = '';
    let s = '';
    for (let i = 0; i < 16; i++) {
      const v = row + i >= from && row + i < to ? img.get(row + i) : -1;
      if (v >= 0) any = true;
      h += (v >= 0 ? hex(v, 2) : '--') + (i === 7 ? '  ' : ' ');
      s += v >= 0x20 && v < 0x7f ? String.fromCharCode(v) : v >= 0 ? '.' : ' ';
    }
    if (any) out.push(`${hex(row, 8)}  ${h} |${s}|`);
    if (out.length > 100000) break;
  }
  console.log(out.join('\n'));
}

function main(): number {
  const args = parseArgs(process.argv.slice(2));
  const [cmd, ...rest] = args._;
  const f = args.flags;
  includeAfterEof = !!f.all; // --all: read past EOF records (concatenated files)
  if (f.board !== undefined) {
    universalBoard = f.board === true ? NaN : parseInt(f.board.replace(/^0x/i, ''), 16);
    if (!Number.isInteger(universalBoard) || universalBoard < 0 || universalBoard > 0xffff) {
      console.error('--board needs a hex board ID such as 9900 or 9903');
      return 2;
    }
  }
  try {
    switch (cmd) {
      case 'info': {
        if (!rest[0]) break;
        // Several files with --json → one JSON object per line (used by the cross-validator).
        for (const path of rest) {
          const raw = new Uint8Array(readFileSync(path));
          try {
            const t0 = performance.now();
            const r = parseFirmware(raw, { lenient: !!f.lenient, includeAfterEof, universalBoard });
            const ms = performance.now() - t0;
            if (f.json) console.log(JSON.stringify({ ...infoJson(path, r, raw), path, parse_ms: Number(ms.toFixed(2)) }));
            else printInfo(path, r, raw);
          } catch (e) {
            if (!(e instanceof ParseError) || !f.json) throw e;
            console.log(JSON.stringify({ file: basename(path), path, fatal: e.diagnostic }));
          }
        }
        return 0;
      }
      case 'diff':
        if (!rest[1]) break;
        cmdDiff(rest[0], rest[1], f);
        return 0;
      case 'dump': {
        if (!rest[0]) break;
        const img = load(rest[0], !!f.lenient).image;
        cmdDump(img, num(f.from, img.start), num(f.to, img.end));
        return 0;
      }
      case 'convert': {
        if (!rest[0] || typeof f.to !== 'string') break;
        const r = load(rest[0], !!f.lenient);
        const outPath = typeof f.out === 'string' ? f.out : null;
        let data: string | Uint8Array;
        if (f.to === 'ihex') data = writeIntelHex(r.image, { start: r.start, eol: '\r\n' });
        else if (f.to === 'srec') data = writeSrec(r.image, { start: r.start?.kind === 'linear' ? r.start.address : null });
        else if (f.to === 'bin') data = writeBinary(r.image, r.image.start, r.image.end, num(f.fill, 0xff));
        else break;
        if (outPath) writeFileSync(outPath, data);
        else process.stdout.write(data);
        return 0;
      }
      case 'crc': {
        if (!rest[0]) break;
        const img = load(rest[0], !!f.lenient).image;
        const from = num(f.from, img.start);
        const to = num(f.to, img.end);
        const bin = writeBinary(img, from, to, num(f.fill, 0xff));
        const algos = typeof f.algo === 'string' ? CRC_SPECS.filter((s) => s.id === f.algo) : CRC_SPECS;
        for (const s of algos) console.log(`${s.id.padEnd(20)} 0x${hex(new Crc(s).update(bin).digest(), s.width / 4)}`);
        return 0;
      }
    }
    console.error('usage: hexflex info|diff|dump|convert|crc … (see source header)');
    return 2;
  } catch (e) {
    if (e instanceof ParseError) {
      if (f.json) console.log(JSON.stringify({ fatal: e.diagnostic }));
      else console.error(`error: ${e.message}`);
      return 1;
    }
    throw e;
  }
}

process.exitCode = main();
