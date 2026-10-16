/**
 * Checksums and CRCs. CRCs use the Rocksoft parameter model (width, poly, init,
 * refin, refout, xorout) with a table per algorithm, so adding a preset is one line.
 * Every preset's catalogue check value (CRC of ASCII "123456789") is verified by tests.
 */

export interface CrcSpec {
  id: string;
  name: string;
  width: 8 | 16 | 32;
  poly: number;
  init: number;
  refin: boolean;
  refout: boolean;
  xorout: number;
  /** CRC of ASCII "123456789". */
  check: number;
  /** Feed 32-bit little-endian words MSB-first (STM32 hardware CRC unit). */
  wordSwap?: boolean;
  note?: string;
}

export const CRC_SPECS: readonly CrcSpec[] = [
  { id: 'crc32', name: 'CRC-32 (zlib, Ethernet)', width: 32, poly: 0x04c11db7, init: 0xffffffff, refin: true, refout: true, xorout: 0xffffffff, check: 0xcbf43926 },
  {
    id: 'crc32-stm32',
    name: 'CRC-32/STM32 (hardware unit, word-wise)',
    width: 32,
    poly: 0x04c11db7,
    init: 0xffffffff,
    refin: false,
    refout: false,
    xorout: 0,
    check: 0x0376e6e7, // MPEG-2 check; the word-swap only matters for whole words
    wordSwap: true,
    note: 'CRC-32/MPEG-2 over 32-bit little-endian words, as the STM32 CRC peripheral computes it with default settings. Length should be a multiple of 4.',
  },
  { id: 'crc32-mpeg2', name: 'CRC-32/MPEG-2', width: 32, poly: 0x04c11db7, init: 0xffffffff, refin: false, refout: false, xorout: 0, check: 0x0376e6e7 },
  { id: 'crc32c', name: 'CRC-32C (Castagnoli)', width: 32, poly: 0x1edc6f41, init: 0xffffffff, refin: true, refout: true, xorout: 0xffffffff, check: 0xe3069283 },
  { id: 'crc32-bzip2', name: 'CRC-32/BZIP2', width: 32, poly: 0x04c11db7, init: 0xffffffff, refin: false, refout: false, xorout: 0xffffffff, check: 0xfc891918 },
  { id: 'crc16-ccitt-false', name: 'CRC-16/CCITT-FALSE (IBM-3740)', width: 16, poly: 0x1021, init: 0xffff, refin: false, refout: false, xorout: 0, check: 0x29b1 },
  { id: 'crc16-xmodem', name: 'CRC-16/XMODEM', width: 16, poly: 0x1021, init: 0, refin: false, refout: false, xorout: 0, check: 0x31c3 },
  { id: 'crc16-kermit', name: 'CRC-16/KERMIT', width: 16, poly: 0x1021, init: 0, refin: true, refout: true, xorout: 0, check: 0x2189 },
  { id: 'crc16-modbus', name: 'CRC-16/MODBUS', width: 16, poly: 0x8005, init: 0xffff, refin: true, refout: true, xorout: 0, check: 0x4b37 },
  { id: 'crc16-arc', name: 'CRC-16/ARC', width: 16, poly: 0x8005, init: 0, refin: true, refout: true, xorout: 0, check: 0xbb3d },
  { id: 'crc8', name: 'CRC-8 (SMBus)', width: 8, poly: 0x07, init: 0, refin: false, refout: false, xorout: 0, check: 0xf4 },
  { id: 'crc8-maxim', name: 'CRC-8/MAXIM (1-Wire)', width: 8, poly: 0x31, init: 0, refin: true, refout: true, xorout: 0, check: 0xa1 },
];

const tables = new Map<string, Uint32Array>();

function reflect(v: number, bits: number): number {
  let r = 0;
  for (let i = 0; i < bits; i++) {
    r = (r << 1) | (v & 1);
    v >>>= 1;
  }
  return r >>> 0;
}

function tableFor(spec: CrcSpec): Uint32Array {
  let t = tables.get(spec.id);
  if (t) return t;
  t = new Uint32Array(256);
  const w = spec.width;
  const top = 2 ** (w - 1);
  const mask = w === 32 ? 0xffffffff : (1 << w) - 1;
  if (spec.refin) {
    const rpoly = reflect(spec.poly, w);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ rpoly : c >>> 1;
      t[n] = c >>> 0;
    }
  } else {
    for (let n = 0; n < 256; n++) {
      let c = (n * 2 ** (w - 8)) >>> 0;
      for (let k = 0; k < 8; k++) {
        c = c >= top ? (((c - top) * 2) ^ spec.poly) >>> 0 : (c * 2) >>> 0;
        c = (c & mask) >>> 0;
      }
      t[n] = c;
    }
  }
  tables.set(spec.id, t);
  return t;
}

/** Incremental CRC: create(), update() any number of times, digest(). */
export class Crc {
  private crc: number;
  private readonly t: Uint32Array;
  private readonly spec: CrcSpec;
  private readonly mask: number;
  /** Pending bytes for word-swapped specs. */
  private pending: number[] = [];

  constructor(spec: CrcSpec) {
    this.spec = spec;
    this.t = tableFor(spec);
    this.mask = spec.width === 32 ? 0xffffffff : (1 << spec.width) - 1;
    this.crc = spec.refin ? reflect(spec.init, spec.width) : spec.init;
  }

  update(data: Uint8Array): this {
    if (this.spec.wordSwap) {
      let i = 0;
      // Complete a pending partial word first.
      while (this.pending.length && i < data.length) {
        this.pending.push(data[i++]);
        if (this.pending.length === 4) {
          const p = this.pending;
          this.pending = [];
          this.raw(Uint8Array.of(p[3], p[2], p[1], p[0]));
        }
      }
      const whole = (data.length - i) & ~3;
      if (whole) {
        const sw = new Uint8Array(whole);
        for (let k = 0; k < whole; k += 4) {
          sw[k] = data[i + k + 3];
          sw[k + 1] = data[i + k + 2];
          sw[k + 2] = data[i + k + 1];
          sw[k + 3] = data[i + k];
        }
        this.raw(sw);
        i += whole;
      }
      for (; i < data.length; i++) this.pending.push(data[i]);
      return this;
    }
    this.raw(data);
    return this;
  }

  private raw(data: Uint8Array): void {
    const t = this.t;
    let c = this.crc;
    const w = this.spec.width;
    if (this.spec.refin) {
      for (let i = 0; i < data.length; i++) c = t[(c ^ data[i]) & 0xff] ^ (c >>> 8);
    } else if (w === 8) {
      for (let i = 0; i < data.length; i++) c = t[(c ^ data[i]) & 0xff];
    } else {
      const shift = w - 8;
      const mask = this.mask;
      for (let i = 0; i < data.length; i++) c = (t[((c >>> shift) ^ data[i]) & 0xff] ^ (c << 8)) & mask;
    }
    this.crc = c >>> 0;
  }

  digest(): number {
    let c = this.crc;
    if (this.spec.wordSwap && this.pending.length) {
      // Trailing partial word: feed remaining bytes as-is (documented limitation).
      const p = this.pending;
      this.pending = [];
      this.raw(Uint8Array.from(p));
      c = this.crc;
    }
    if (this.spec.refin !== this.spec.refout) c = reflect(c, this.spec.width);
    return ((c ^ this.spec.xorout) & this.mask) >>> 0;
  }
}

export function crc(specId: string, data: Uint8Array): number {
  const spec = CRC_SPECS.find((s) => s.id === specId);
  if (!spec) throw new Error(`Unknown CRC ${specId}`);
  return new Crc(spec).update(data).digest();
}

export function crc32(data: Uint8Array): number {
  return crc('crc32', data);
}

export interface SumSpec {
  id: string;
  name: string;
  compute(data: Uint8Array): number;
  width: 8 | 16 | 32;
}

export const SUM_SPECS: readonly SumSpec[] = [
  { id: 'sum8', name: 'Sum-8 (byte sum mod 256)', width: 8, compute: (d) => sum(d) & 0xff },
  { id: 'sum8-twos', name: "Sum-8 two's complement", width: 8, compute: (d) => (0x100 - (sum(d) & 0xff)) & 0xff },
  { id: 'sum16', name: 'Sum-16 (byte sum mod 2^16)', width: 16, compute: (d) => sum(d) & 0xffff },
  { id: 'sum32', name: 'Sum-32 (byte sum mod 2^32)', width: 32, compute: (d) => sum(d) % 0x1_0000_0000 },
  { id: 'xor8', name: 'XOR-8', width: 8, compute: (d) => d.reduce((a, b) => a ^ b, 0) },
];

function sum(d: Uint8Array): number {
  let s = 0;
  for (let i = 0; i < d.length; i++) s += d[i];
  return s;
}
