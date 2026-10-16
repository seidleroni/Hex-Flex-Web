import { parseIntelHex } from './ihex';
import { parseSrec } from './srec';
import type { ParseOptions, ParseResult } from './parse-common';

export type { ParseOptions, ParseResult, StartAddress, LineEnding } from './parse-common';
export { parseIntelHex } from './ihex';
export { parseSrec } from './srec';

/** Pick a parser from the first non-blank character: ':' → Intel HEX, 'S' → S-record. */
export function detectFormat(buf: Uint8Array): 'ihex' | 'srec' {
  for (let i = 0; i < buf.length && i < 65536; i++) {
    const c = buf[i];
    if (c === 58) return 'ihex';
    if ((c === 83 || c === 115) && i + 1 < buf.length && buf[i + 1] >= 48 && buf[i + 1] <= 57) return 'srec';
    if (c > 32 && c !== 0xef && c !== 0xbb && c !== 0xbf) break;
  }
  return 'ihex';
}

export function parseFirmware(buf: Uint8Array, opts: ParseOptions = {}): ParseResult {
  return detectFormat(buf) === 'srec' ? parseSrec(buf, opts) : parseIntelHex(buf, opts);
}
