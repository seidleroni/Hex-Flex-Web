/**
 * Synthetic demo firmware (no real/proprietary data): a bootloader, an application
 * and a metadata sector, shaped like a typical STM32 package. `sampleImages()`
 * returns v1 and v2 — v2 has a version bump, a few edited tables, ~64 bytes of
 * code inserted (shifting everything after it) and a new section.
 */
import { ImageBuilder, type MemoryImage } from '../core/image';
import { crc32 } from '../core/checksum';
import { writeIntelHex } from '../core/write';

class Rng {
  private s: number;
  constructor(seed: number) {
    this.s = seed >>> 0 || 1;
  }
  next(): number {
    // xorshift32
    let x = this.s;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.s = x >>> 0;
    return this.s;
  }
  byte(): number {
    return this.next() & 0xff;
  }
}

const enc = (s: string) => new TextEncoder().encode(s);

function u32le(v: number): number[] {
  return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
}

/** Thumb-2-ish instruction stream: recurring opcodes, small immediates, low-ish entropy. */
function code(rng: Rng, n: number): number[] {
  const ops = [0xb5, 0x46, 0x68, 0x60, 0xf0, 0xf8, 0x4b, 0x47, 0x2b, 0xd1, 0xbd, 0x20, 0x21, 0xe7, 0x30, 0x00];
  const out: number[] = [];
  while (out.length < n) {
    const r = rng.next();
    out.push((r >>> 8) & 0x3f, ops[r & 15]);
    if ((r & 0x700) === 0) out.push(0x00, 0xbf); // NOP padding
  }
  return out.slice(0, n);
}

function vectorTable(sp: number, codeBase: number, codeLen: number, rng: Rng): number[] {
  const v = [...u32le(sp)];
  for (let i = 1; i < 48; i++) {
    const handler = i < 16 && (i === 7 || i === 8 || i === 9 || i === 10 || i === 13) ? 0 : (codeBase + ((rng.next() % codeLen) & ~1)) | 1;
    v.push(...u32le(handler));
  }
  return v;
}

function sineTable(n: number, amp: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const v = Math.round(amp + amp * Math.sin((2 * Math.PI * i) / n));
    out.push(v & 0xff, (v >>> 8) & 0xff);
  }
  return out;
}

interface Variant {
  version: string;
  shiftInsert: boolean;
  extra: boolean;
}

function build(v: Variant): { image: MemoryImage; start: number } {
  const b = new ImageBuilder();
  // ── Bootloader @ 0x08000000 (identical in both versions)
  {
    const rng = new Rng(0xb007);
    const base = 0x0800_0000;
    const bytes: number[] = vectorTable(0x2002_0000, base + 0x200, 0x5000, rng);
    while (bytes.length < 0x200) bytes.push(0);
    bytes.push(...code(rng, 0x5000));
    bytes.push(...enc('HexFlex demo bootloader v1.2.0\0'), ...enc('(c) 2026 Hex Flex sample firmware\0'));
    while (bytes.length % 16) bytes.push(0xff);
    b.write(base, Uint8Array.from(bytes));
  }
  // ── Application @ 0x08020000
  const appBase = 0x0802_0000;
  {
    const rng = new Rng(0xa9915);
    const bytes: number[] = vectorTable(0x2003_0000, appBase + 0x400, 0x18000, new Rng(0x7ec));
    while (bytes.length < 0x400) bytes.push(0);
    const c1 = code(rng, 0x9000);
    bytes.push(...c1);
    if (v.shiftInsert) bytes.push(...code(new Rng(0x5eed), 64)); // new function → everything after shifts
    bytes.push(...code(rng, 0xf000));
    // String table
    const strings = [
      `HexFlex demo application ${v.version}`,
      `Build ${v.version === 'v1.0.0' ? '2026-03-02' : '2026-10-15'} 14:22:07`,
      'ERROR: sensor timeout on channel %d',
      'WARN: temperature above threshold (%d C)',
      'Calibration table loaded',
      'Entering low-power mode',
      v.version === 'v1.0.0' ? 'Motor controller: PID v3' : 'Motor controller: PID v4 (anti-windup)',
    ];
    for (const s of strings) bytes.push(...enc(s), 0);
    while (bytes.length % 4) bytes.push(0);
    // Lookup tables
    bytes.push(...sineTable(256, v.version === 'v1.0.0' ? 2000 : 2047));
    for (let i = 0; i < 256; i++) bytes.push(Math.round(255 * Math.pow(i / 255, 2.2)));
    // Compressed asset (high entropy)
    const ar = new Rng(0xa55e7);
    for (let i = 0; i < 0x3000; i++) bytes.push(ar.byte());
    b.write(appBase, Uint8Array.from(bytes));
    if (v.extra) {
      // New diagnostics section in v2
      const d: number[] = [...enc('DIAG'), ...u32le(0x0002_0001)];
      d.push(...code(new Rng(0xd1a6), 0x1800));
      b.write(0x0806_0000, Uint8Array.from(d));
    }
  }
  // ── Metadata sector @ 0x081FFC00: magic, version, app length, app CRC32
  {
    const img = b.finalize();
    const rebuilt = new ImageBuilder();
    for (const r of img.runs()) rebuilt.write(r.start, r.bytes);
    const appRun = [...img.runs()].find((r) => r.start === appBase)!;
    const meta = [...enc('HXFL'), ...enc(v.version.padEnd(12, '\0')), ...u32le(appRun.bytes.length), ...u32le(crc32(appRun.bytes))];
    while (meta.length < 0x60) meta.push(0xff);
    rebuilt.write(0x081f_fc00, Uint8Array.from(meta));
    return { image: rebuilt.finalize(), start: appBase + 0x401 };
  }
}

/** File name of a demo build (v1 = 1, v2 = 2). */
export function sampleName(which: 1 | 2): string {
  return `hexflex_demo_${which === 1 ? 'v1.0.0' : 'v1.1.0'}.hex`;
}

export function sampleHex(which: 1 | 2): { name: string; bytes: Uint8Array } {
  const v = which === 1 ? { version: 'v1.0.0', shiftInsert: false, extra: false } : { version: 'v1.1.0', shiftInsert: true, extra: true };
  const { image, start } = build(v);
  const text = writeIntelHex(image, { recordSize: 32, eol: '\r\n', start: { kind: 'linear', address: start } });
  return { name: sampleName(which), bytes: enc(text) };
}
