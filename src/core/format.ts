/** Number/size/address formatting and address-expression parsing. Pure, allocation-light. */

export const HEX2: readonly string[] = Array.from({ length: 256 }, (_, i) => i.toString(16).toUpperCase().padStart(2, '0'));

/** Uppercase hex, zero-padded to `digits` (default 8). Works above 2^32. */
export function hex(n: number, digits = 8): string {
  return n.toString(16).toUpperCase().padStart(digits, '0');
}

/** 0x-prefixed address; widens to 9+ digits only when needed. */
export function addr(n: number): string {
  return '0x' + hex(n, 8);
}

/** Address with an underscore between 16-bit halves: 0x0800_1234. Easier to scan. */
export function addrGrouped(n: number): string {
  const h = hex(n, 8);
  return '0x' + h.slice(0, h.length - 4) + '_' + h.slice(-4);
}

const UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];

/** Human size: 0 B, 512 B, 1.50 KiB, 745.67 KiB, 4.00 GiB. */
export function size(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(2)} ${UNITS[i]}`;
}

/** 1234567 → "1,234,567". */
export function int(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

/** "1 byte", "2 bytes". */
export function bytesWord(n: number): string {
  return `${int(n)} ${n === 1 ? 'byte' : 'bytes'}`;
}

export function percent(part: number, whole: number, digits = 1): string {
  if (whole <= 0) return '0%';
  return `${((part / whole) * 100).toFixed(digits)}%`;
}

/** Printable-ASCII view of a byte (dot for everything else). */
export function asciiChar(b: number): string {
  return b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.';
}

export type AddressExpr =
  | { kind: 'absolute'; value: number }
  | { kind: 'relative'; delta: number };

/**
 * Parse a user-typed address.
 *   0x8004000 | 8004000 | 08004000 | 0800_4000 | 8004000h  → hex (hex is the default radix)
 *   #1234                                                   → decimal
 *   +0x100 | -16 | +#256                                    → relative to the cursor
 *   0x08000000 + 0x200                                      → simple sum/difference
 * Returns null when the input cannot be parsed.
 */
export function parseAddress(input: string): AddressExpr | null {
  let s = input.trim().replace(/[_\s,]/g, '');
  if (!s) return null;
  let relative = 0;
  if (s[0] === '+' || s[0] === '-') {
    relative = s[0] === '+' ? 1 : -1;
    s = s.slice(1);
  }
  // a+b / a-b sums (no leading sign on the first term after relative handling)
  const parts = s.split(/(?=[+-])/);
  let total = 0;
  for (const part of parts) {
    let sign = 1;
    let t = part;
    if (t[0] === '+' || t[0] === '-') {
      sign = t[0] === '-' ? -1 : 1;
      t = t.slice(1);
    }
    const v = parseNumber(t);
    if (v === null) return null;
    total += sign * v;
  }
  if (relative) return { kind: 'relative', delta: relative * total };
  if (total < 0) return null;
  return { kind: 'absolute', value: total };
}

function parseNumber(t: string): number | null {
  if (!t) return null;
  let m: RegExpMatchArray | null;
  // Only '#' marks decimal: suffixes like "1234d" or "0d1234" are valid hex too.
  if ((m = t.match(/^#(\d+)$/))) return Number(m[1]);
  if ((m = t.match(/^0x([0-9a-f]+)$/i)) || (m = t.match(/^([0-9a-f]+)h$/i)) || (m = t.match(/^([0-9a-f]+)$/i))) {
    if (m[1].length > 13) return null;
    return parseInt(m[1], 16);
  }
  return null;
}
