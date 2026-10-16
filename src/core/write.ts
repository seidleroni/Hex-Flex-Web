/** Serialise a MemoryImage back to Intel HEX / S-records / raw binary. */
import { HEX2 } from './format';
import type { MemoryImage } from './image';
import type { StartAddress } from './parse-common';

export interface IntelHexWriteOptions {
  /** Data bytes per record (1–255). Default 32. */
  recordSize?: number;
  /** Line ending. Default '\n'. */
  eol?: string;
  start?: StartAddress | null;
  /** Use 02 (segment) addressing instead of 04 (linear). Only valid below 1 MiB. */
  segmentAddressing?: boolean;
  lowercase?: boolean;
}

export function writeIntelHex(image: MemoryImage, opts: IntelHexWriteOptions = {}): string {
  const size = Math.max(1, Math.min(255, opts.recordSize ?? 32));
  const eol = opts.eol ?? '\n';
  const out: string[] = [];
  const rec = (type: number, offset: number, data: ArrayLike<number>) => {
    let sum = data.length + (offset >> 8) + (offset & 0xff) + type;
    let s = ':' + HEX2[data.length] + HEX2[offset >> 8] + HEX2[offset & 0xff] + HEX2[type];
    for (let i = 0; i < data.length; i++) {
      s += HEX2[data[i]];
      sum += data[i];
    }
    s += HEX2[(0x100 - (sum & 0xff)) & 0xff];
    out.push(opts.lowercase ? s.toLowerCase() : s);
  };

  let curBase = -1;
  for (const run of image.runs()) {
    let a = run.start;
    let i = 0;
    while (i < run.bytes.length) {
      let base: number;
      let offset: number;
      let limit: number; // bytes until the next base change is required
      if (opts.segmentAddressing) {
        // Use the segment so that offset < 0x10000; prefer 64 KiB-aligned segments.
        base = Math.floor(a / 0x10000) * 0x10000;
        offset = a - base;
        limit = 0x10000 - offset;
        if (base !== curBase) {
          const seg = base / 16;
          rec(0x02, 0, [seg >> 8, seg & 0xff]);
          curBase = base;
        }
      } else {
        base = Math.floor(a / 0x10000) * 0x10000;
        offset = a - base;
        limit = 0x10000 - offset;
        if (base !== curBase) {
          const ulba = base / 0x10000;
          rec(0x04, 0, [ulba >> 8, ulba & 0xff]);
          curBase = base;
        }
      }
      const n = Math.min(size, run.bytes.length - i, limit);
      rec(0x00, offset, run.bytes.subarray(i, i + n));
      i += n;
      a += n;
    }
  }
  const st = opts.start;
  if (st) {
    if (st.kind === 'segment') rec(0x03, 0, [st.cs >> 8, st.cs & 0xff, st.ip >> 8, st.ip & 0xff]);
    else rec(0x05, 0, [(st.address / 0x1000000) & 0xff, (st.address >> 16) & 0xff, (st.address >> 8) & 0xff, st.address & 0xff]);
  }
  out.push(opts.lowercase ? ':00000001ff' : ':00000001FF');
  return out.join(eol) + eol;
}

export interface SrecWriteOptions {
  recordSize?: number;
  eol?: string;
  header?: string;
  start?: number | null;
  /** 1 = S1 (16-bit), 2 = S2 (24-bit), 3 = S3 (32-bit). Default: smallest that fits. */
  addressBytes?: 2 | 3 | 4;
}

export function writeSrec(image: MemoryImage, opts: SrecWriteOptions = {}): string {
  const size = Math.max(1, Math.min(250, opts.recordSize ?? 32));
  const eol = opts.eol ?? '\n';
  const ab = opts.addressBytes ?? (image.end <= 0x10000 ? 2 : image.end <= 0x1000000 ? 3 : 4);
  const dataType = ab - 1; // S1/S2/S3
  const out: string[] = [];
  const rec = (type: number, address: number, addrBytes: number, data: ArrayLike<number>) => {
    const count = addrBytes + data.length + 1;
    let sum = count;
    let s = 'S' + type + HEX2[count];
    for (let k = addrBytes - 1; k >= 0; k--) {
      const b = Math.floor(address / 256 ** k) & 0xff;
      s += HEX2[b];
      sum += b;
    }
    for (let i = 0; i < data.length; i++) {
      s += HEX2[data[i]];
      sum += data[i];
    }
    s += HEX2[0xff - (sum & 0xff)];
    out.push(s);
  };
  rec(0, 0, 2, Array.from(opts.header ?? '', (c) => c.charCodeAt(0) & 0xff));
  let records = 0;
  for (const run of image.runs()) {
    for (let i = 0; i < run.bytes.length; i += size) {
      rec(dataType, run.start + i, ab, run.bytes.subarray(i, Math.min(run.bytes.length, i + size)));
      records++;
    }
  }
  if (records <= 0xffff) rec(5, records, 2, []);
  else if (records <= 0xffffff) rec(6, records, 3, []);
  rec(11 - ab /* S9/S8/S7 */, opts.start ?? 0, ab, []);
  return out.join(eol) + eol;
}

/** Raw binary of [start, end) with holes filled. */
export function writeBinary(image: MemoryImage, start: number, end: number, fill = 0xff): Uint8Array {
  const out = new Uint8Array(end - start).fill(fill);
  for (const r of image.runs(start, end)) out.set(r.bytes, r.start - start);
  return out;
}
