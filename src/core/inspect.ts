/** Typed interpretations of the bytes at an address (data inspector). */
import type { MemoryImage } from './image';
import { hex } from './format';

export interface Interpretation {
  label: string;
  /** Formatted value, or null if not enough contiguous defined bytes. */
  le: string | null;
  be: string | null;
  size: number;
}

export function inspectAt(image: MemoryImage, address: number): Interpretation[] {
  const raw = image.slice(address, 8);
  const buf = new Uint8Array(8);
  buf.set(raw);
  const dv = new DataView(buf.buffer);
  const have = raw.length;
  const row = (label: string, size: number, f: (le: boolean) => string): Interpretation => ({
    label,
    size,
    le: have >= size ? f(true) : null,
    be: have >= size ? f(false) : null,
  });
  return [
    row('u8', 1, () => `${dv.getUint8(0)}  (0x${hex(dv.getUint8(0), 2)})`),
    row('i8', 1, () => `${dv.getInt8(0)}`),
    row('u16', 2, (le) => `${dv.getUint16(0, le)}  (0x${hex(dv.getUint16(0, le), 4)})`),
    row('i16', 2, (le) => `${dv.getInt16(0, le)}`),
    row('u32', 4, (le) => `${dv.getUint32(0, le)}  (0x${hex(dv.getUint32(0, le), 8)})`),
    row('i32', 4, (le) => `${dv.getInt32(0, le)}`),
    row('u64', 8, (le) => `${dv.getBigUint64(0, le)}`),
    row('i64', 8, (le) => `${dv.getBigInt64(0, le)}`),
    row('f32', 4, (le) => fmtFloat(dv.getFloat32(0, le))),
    row('f64', 8, (le) => fmtFloat(dv.getFloat64(0, le))),
    row('binary', 1, () => dv.getUint8(0).toString(2).padStart(8, '0')),
  ];
}

function fmtFloat(v: number): string {
  if (Number.isNaN(v)) return 'NaN';
  if (!Number.isFinite(v)) return v > 0 ? '+∞' : '−∞';
  const a = Math.abs(v);
  if (a !== 0 && (a < 1e-6 || a >= 1e15)) return v.toExponential(6);
  return String(Number(v.toPrecision(9)));
}

export interface VectorTable {
  address: number;
  initialSp: number;
  reset: number;
  entries: Array<{ name: string; value: number; ok: boolean; hint: string }>;
  plausible: boolean;
}

const CORTEX_M_VECTORS = ['Initial SP', 'Reset', 'NMI', 'HardFault', 'MemManage', 'BusFault', 'UsageFault'];

/**
 * Decode a Cortex-M vector table at `address`. Plausible when the initial SP
 * points into an SRAM-like region (0x1000_0000–0x3FFF_FFFF, word aligned) and the
 * reset vector is odd (Thumb) and lands inside defined data of the image.
 */
export function decodeVectorTable(image: MemoryImage, address: number): VectorTable | null {
  const raw = image.slice(address, 4 * CORTEX_M_VECTORS.length);
  if (raw.length < 8) return null;
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const entries: VectorTable['entries'] = [];
  for (let i = 0; i * 4 + 4 <= raw.length && i < CORTEX_M_VECTORS.length; i++) {
    const v = dv.getUint32(i * 4, true);
    if (i === 0) {
      const ok = v >= 0x1000_0000 && v < 0x4000_0000 && (v & 3) === 0;
      entries.push({ name: CORTEX_M_VECTORS[i], value: v, ok, hint: ok ? 'in SRAM range' : 'not an SRAM address' });
    } else {
      const thumb = (v & 1) === 1;
      const inImage = image.has(v - 1);
      const ok = v === 0 ? i > 1 : thumb && inImage;
      entries.push({
        name: CORTEX_M_VECTORS[i],
        value: v,
        ok,
        hint: v === 0 ? 'unused' : !thumb ? 'even address (not Thumb)' : inImage ? 'handler in image' : 'outside image',
      });
    }
  }
  const plausible = entries[0].ok && entries[1].ok;
  return { address, initialSp: entries[0].value, reset: entries[1].value, entries, plausible };
}

export interface CortexMEvidence {
  how: 'vector-table' | 'imx-rt-ivt';
  address: number;
}

/**
 * Look for evidence that an image is Cortex-M code: a vector table at a block start or at
 * any 256-byte boundary in a block's first 64 KiB (an MBR or boot header often comes
 * first — nRF51 SoftDevices put theirs at 0x1000), or an NXP i.MX RT image vector table
 * (Teensy 4.x: FlexSPI config block, IVT at +0x1000, vectors only in RAM).
 * Scanning many offsets needs a stricter test than decodeVectorTable's: of the first 16
 * entries, SP, Reset, NMI and HardFault must be valid and at most one other entry may be
 * neither 0 nor a Thumb pointer into the image (NXP LPC parts keep a checksum there).
 */
export function findCortexM(image: MemoryImage, blocks: ReadonlyArray<{ start: number; end: number }>): CortexMEvidence | null {
  const word = (raw: Uint8Array, i: number) => (raw[i * 4] | (raw[i * 4 + 1] << 8) | (raw[i * 4 + 2] << 16) | (raw[i * 4 + 3] << 24)) >>> 0;
  const thumbIn = (v: number) => (v & 1) === 1 && image.has(v - 1);
  for (const b of blocks) {
    for (const off of [0, 0x400, 0x1000]) {
      const at = b.start + off;
      const raw = image.slice(at, 0x18);
      // IVT: header (tag 0xD1, length 0x0020 big-endian, version 0x40–0x43), entry point
      // (the ROM ignores the Thumb bit), …, and at +0x14 a pointer to the IVT itself.
      if (raw.length === 0x18 && raw[0] === 0xd1 && raw[1] === 0x00 && raw[2] === 0x20 && (raw[3] & 0xfc) === 0x40 && word(raw, 5) === at && image.has(word(raw, 1) & ~1)) {
        return { how: 'imx-rt-ivt', address: at };
      }
    }
    const limit = Math.min(b.end, b.start + 0x10000);
    // (Arithmetic rounding: addresses can exceed 2^31, where bitwise operators go negative.)
    for (let a = b.start; a + 32 <= limit; a = Math.floor(a / 256) * 256 + 256) {
      const raw = image.slice(a, 64);
      if (raw.length < 32) continue;
      const sp = word(raw, 0);
      if (sp < 0x1000_0000 || sp >= 0x4000_0000 || sp & 3) continue;
      if (!thumbIn(word(raw, 1)) || !thumbIn(word(raw, 2)) || !thumbIn(word(raw, 3))) continue;
      let odd = 0;
      for (let i = 4; i * 4 < raw.length; i++) {
        const v = word(raw, i);
        if (v !== 0 && !thumbIn(v)) odd++;
      }
      if (odd <= 1) return { how: 'vector-table', address: a };
    }
  }
  return null;
}
