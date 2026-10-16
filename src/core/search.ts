/** Byte-pattern and text search over the defined bytes of an image. */
import type { MemoryImage } from './image';

export interface Pattern {
  bytes: Uint8Array;
  /** 1 = must match, 0 = wildcard. null = all bytes must match. */
  care: Uint8Array | null;
}

/**
 * Parse a hex pattern: "DE AD BE EF", "deadbeef", "DE ?? BE ?F" ('?' wildcards a nibble,
 * '??' a byte). Returns null if invalid.
 */
export function parseHexPattern(input: string): Pattern | null {
  const s = input.replace(/0x/gi, '').replace(/[\s,]/g, '');
  if (!s || s.length % 2 || !/^[0-9a-fA-F?]+$/.test(s)) return null;
  const n = s.length / 2;
  const bytes = new Uint8Array(n);
  const care = new Uint8Array(n);
  let wild = false;
  for (let i = 0; i < n; i++) {
    const hi = s[2 * i];
    const lo = s[2 * i + 1];
    if (hi === '?' || lo === '?') {
      // nibble wildcards are rounded to whole-byte wildcards when both are '?'
      if (hi === '?' && lo === '?') {
        care[i] = 0;
        wild = true;
        continue;
      }
      // Partial nibble wildcard: encode as care mask in the high bits (handled below).
      care[i] = hi === '?' ? 0x0f : 0xf0;
      bytes[i] = parseInt((hi === '?' ? '0' : hi) + (lo === '?' ? '0' : lo), 16);
      wild = true;
      continue;
    }
    care[i] = 0xff;
    bytes[i] = parseInt(hi + lo, 16);
  }
  return { bytes, care: wild ? care : null };
}

export function textPattern(text: string, caseInsensitive = false): Pattern {
  const bytes = new TextEncoder().encode(caseInsensitive ? text.toLowerCase() : text);
  return { bytes, care: null };
}

/** Find matches (non-overlapping is not required — every start offset is reported). Matches never span holes. */
export function findAll(image: MemoryImage, pattern: Pattern, max = 100_000, caseFold = false): number[] {
  const out: number[] = [];
  const p = pattern.bytes;
  const m = p.length;
  if (m === 0) return out;
  const care = pattern.care;
  for (const run of image.runs()) {
    const b = run.bytes;
    const last = b.length - m;
    if (!care && !caseFold) {
      const first = p[0];
      for (let i = b.indexOf(first); i !== -1 && i <= last; i = b.indexOf(first, i + 1)) {
        let k = 1;
        while (k < m && b[i + k] === p[k]) k++;
        if (k === m) {
          out.push(run.start + i);
          if (out.length >= max) return out;
        }
      }
    } else {
      for (let i = 0; i <= last; i++) {
        let k = 0;
        for (; k < m; k++) {
          let v = b[i + k];
          if (caseFold && v >= 65 && v <= 90) v += 32;
          const c = care ? care[k] : 0xff;
          if ((v & c) !== (p[k] & c)) break;
        }
        if (k === m) {
          out.push(run.start + i);
          if (out.length >= max) return out;
        }
      }
    }
  }
  return out;
}

export interface FoundString {
  address: number;
  text: string;
}

/** `strings`-style extraction: printable ASCII runs of at least minLength (tab allowed). */
export function extractStrings(image: MemoryImage, minLength = 4, max = 200_000): FoundString[] {
  const out: FoundString[] = [];
  for (const run of image.runs()) {
    const b = run.bytes;
    let s = -1;
    for (let i = 0; i <= b.length; i++) {
      const c = i < b.length ? b[i] : 0;
      const printable = (c >= 0x20 && c < 0x7f) || c === 0x09;
      if (printable) {
        if (s < 0) s = i;
      } else if (s >= 0) {
        if (i - s >= minLength) {
          let text = '';
          for (let k = s; k < i; k += 4096) text += String.fromCharCode(...b.subarray(k, Math.min(i, k + 4096)));
          out.push({ address: run.start + s, text });
          if (out.length >= max) return out;
        }
        s = -1;
      }
    }
  }
  return out;
}
