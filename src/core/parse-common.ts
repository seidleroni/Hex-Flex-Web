import type { Diagnostic } from './diagnostics';
import { ParseError } from './diagnostics';
import { ImageBuilder, type MemoryImage } from './image';
import { addr as fmtAddr } from './format';

export type StartAddress =
  | { kind: 'linear'; address: number } // Intel 05 (EIP), S7/S8/S9
  | { kind: 'segment'; cs: number; ip: number }; // Intel 03 (CS:IP)

export type LineEnding = 'CRLF' | 'LF' | 'CR' | 'mixed' | 'none';

export interface ParseResult {
  format: 'ihex' | 'srec';
  image: MemoryImage;
  diagnostics: Diagnostic[];
  errorCount: number;
  warningCount: number;
  start: StartAddress | null;
  /** S-record S0 header text, if any. */
  header: string | null;
  records: {
    total: number;
    data: number;
    /** Count per record type (Intel: '00'..'05'; S-record: 'S0'..'S9'). */
    byType: Record<string, number>;
    minDataLength: number;
    maxDataLength: number;
  };
  lines: number;
  lineEnding: LineEnding;
  sawEof: boolean;
  /** Total bytes written more than once. */
  overlapBytes: number;
  /** Images found after the first EOF record (only counted with includeAfterEof). */
  concatenated: number;
  /** Lines of records ignored after the EOF record (0 with includeAfterEof). */
  ignoredRecordLines: number;
  /** Set for a micro:bit Universal Hex: the boards in the file and the one extracted. */
  universal: { boards: UniversalBoard[]; board: number } | null;
}

export interface ParseOptions {
  /** Collect record errors as diagnostics and keep going instead of throwing. */
  lenient?: boolean;
  /** Cap on stored diagnostics (counts keep counting). Default 500. */
  maxDiagnostics?: number;
  /**
   * Keep reading records after an end-of-file record, treating the file as several
   * concatenated images (each EOF resets the address base). Default: stop at EOF.
   */
  includeAfterEof?: boolean;
  /**
   * micro:bit Universal Hex: the board ID whose image to extract (e.g. 0x9901 for V1,
   * 0x9903 for V2). Default: the first board in the file.
   */
  universalBoard?: number;
}

/** One image inside a micro:bit Universal Hex. */
export interface UniversalBoard {
  id: number;
  /** Data bytes in the file for this board. */
  bytes: number;
}

export const HEX_LUT: Int8Array = (() => {
  const t = new Int8Array(256).fill(-1);
  for (let i = 0; i < 10; i++) t[48 + i] = i;
  for (let i = 0; i < 6; i++) {
    t[65 + i] = 10 + i;
    t[97 + i] = 10 + i;
  }
  return t;
})();

export const CH_CR = 13;
export const CH_LF = 10;
export const CH_SP = 32;
export const CH_TAB = 9;

/** Shared bookkeeping for the text-format parsers. */
export class ParseContext {
  readonly builder = new ImageBuilder();
  readonly diagnostics: Diagnostic[] = [];
  errorCount = 0;
  warningCount = 0;
  overlapBytes = 0;
  private truncated = false;
  private lastOverlap: Diagnostic | null = null;
  private lastOverlapDiffers = false;
  private lastOverlapCount = 0;
  readonly lenient: boolean;
  private readonly maxDiagnostics: number;

  constructor(opts: ParseOptions) {
    this.lenient = !!opts.lenient;
    this.maxDiagnostics = opts.maxDiagnostics ?? 500;
  }

  /** Record an error. Throws in strict mode. */
  error(d: Omit<Diagnostic, 'severity'>): void {
    const diag: Diagnostic = { severity: 'error', ...d };
    this.errorCount++;
    if (!this.lenient) throw new ParseError(diag);
    this.push(diag);
  }

  warn(d: Omit<Diagnostic, 'severity'>): void {
    this.warningCount++;
    this.push({ severity: 'warning', ...d });
  }

  info(d: Omit<Diagnostic, 'severity'>): void {
    this.push({ severity: 'info', ...d });
  }

  private push(d: Diagnostic): void {
    if (this.diagnostics.length < this.maxDiagnostics) {
      this.diagnostics.push(d);
    } else if (!this.truncated) {
      this.truncated = true;
      this.diagnostics.push({
        severity: 'info',
        code: 'truncated',
        message: `Only the first ${this.maxDiagnostics} problems are listed.`,
      });
    }
  }

  /** Write data, folding consecutive overlaps on adjacent addresses into one warning. */
  write(address: number, data: Uint8Array, line: number): void {
    const o = this.builder.write(address, data);
    if (!o) return;
    this.overlapBytes += o.count;
    const last = this.lastOverlap;
    if (last && last.endAddress === o.start && this.lastOverlapDiffers === o.differs) {
      last.endAddress = o.end;
      this.lastOverlapCount += o.count;
      last.message = overlapMessage(last.address!, o.end, this.lastOverlapCount, o.differs, last.line!);
      return;
    }
    const before = this.diagnostics.length;
    this.warn({
      code: 'overlap',
      message: overlapMessage(o.start, o.end, o.count, o.differs, line),
      line,
      address: o.start,
      endAddress: o.end,
    });
    this.lastOverlap = this.diagnostics.length > before ? this.diagnostics[this.diagnostics.length - 1] : null;
    this.lastOverlapDiffers = o.differs;
    this.lastOverlapCount = o.count;
  }
}

function overlapMessage(start: number, end: number, n: number, differs: boolean, line: number): string {
  return (
    `${n} ${n === 1 ? 'byte' : 'bytes'} ${n === end - start ? 'at' : 'within'} ${fmtAddr(start)}–${fmtAddr(end - 1)} written more than once ` +
    `(from line ${line})` +
    (differs ? ' with different values; the later value wins.' : ' with the same values.')
  );
}

/**
 * Sniff a buffer and describe what it is when it is clearly not a text firmware
 * format. Returns null when it might be one.
 */
export function sniffForeign(buf: Uint8Array): string | null {
  const head = (n: number) => String.fromCharCode(...buf.subarray(0, n));
  if (buf.length >= 4 && buf[0] === 0x7f && head(4).slice(1) === 'ELF') return 'an ELF executable';
  if (head(5) === '%PDF-') return 'a PDF document';
  if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 3 && buf[3] === 4) return 'a ZIP archive (or Office document)';
  if (head(4) === '\x89PNG') return 'a PNG image';
  const n = Math.min(buf.length, 4096);
  for (let i = 0; i < n; i++) {
    const c = buf[i];
    if (c === 0 || (c < 0x09) || (c > 0x0d && c < 0x20 && c !== 0x1a)) return 'a binary file';
  }
  return null;
}

/** Count the line breaks in buf[from..] (used after an early stop at the EOF record). */
export function countBreaks(buf: Uint8Array, from: number): { crlf: number; lf: number; cr: number } {
  let crlf = 0;
  let lf = 0;
  let cr = 0;
  for (let i = from; i < buf.length; i++) {
    const c = buf[i];
    if (c === CH_LF) lf++;
    else if (c === CH_CR) {
      if (buf[i + 1] === CH_LF) {
        crlf++;
        i++;
      } else cr++;
    }
  }
  return { crlf, lf, cr };
}

export function lineEndingOf(crlf: number, lf: number, cr: number): LineEnding {
  const kinds = (crlf ? 1 : 0) + (lf ? 1 : 0) + (cr ? 1 : 0);
  if (kinds === 0) return 'none';
  if (kinds > 1) return 'mixed';
  return crlf ? 'CRLF' : lf ? 'LF' : 'CR';
}

export function describeChar(c: number): string {
  if (c >= 0x21 && c < 0x7f) return `'${String.fromCharCode(c)}'`;
  if (c === 0x20) return 'a space';
  if (c === 0x09) return 'a tab';
  return `byte 0x${c.toString(16).toUpperCase().padStart(2, '0')}`;
}
