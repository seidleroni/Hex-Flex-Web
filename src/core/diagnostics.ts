export type Severity = 'error' | 'warning' | 'info';

export type DiagnosticCode =
  // Fatal / record errors
  | 'not-hex' // file does not look like the expected format at all
  | 'binary' // NUL or other binary bytes in a text format
  | 'start-code' // line does not start with ':' (or 'S' for S-records)
  | 'hex-digit' // non-hex character inside a record
  | 'odd-digits' // record has an odd number of hex digits
  | 'too-short' // record shorter than the minimum header
  | 'length-mismatch' // byte count disagrees with the record length
  | 'checksum' // checksum mismatch
  | 'record-length' // record type requires a specific byte count
  | 'record-type' // unknown / unsupported record type
  | 'address-wrap' // data wrapped around an address boundary
  // Warnings
  | 'address-field' // non-zero address field on a record that ignores it
  | 'no-eof' // file ended without an EOF/termination record
  | 'after-eof' // content after the EOF record (ignored)
  | 'overlap' // data written twice to the same address
  | 'duplicate-start' // more than one start-address record
  | 'record-count' // S5/S6 count disagrees with the actual data record count
  | 'empty' // file has no data
  | 'universal-hex' // micro:bit Universal Hex: boards found, board shown (info)
  | 'universal-board' // the requested Universal Hex board is not in the file
  | 'truncated'; // diagnostic list hit its cap

export interface Diagnostic {
  severity: Severity;
  code: DiagnosticCode;
  message: string;
  /** 1-based line number in the source file. */
  line?: number;
  /** 1-based column within the line. */
  column?: number;
  /** Number of characters the problem spans, for highlighting. */
  span?: number;
  /** Address range the problem concerns ([address, endAddress) ). */
  address?: number;
  endAddress?: number;
}

export class ParseError extends Error {
  readonly diagnostic: Diagnostic;
  constructor(d: Diagnostic) {
    super(d.line ? `Line ${d.line}${d.column ? `, column ${d.column}` : ''}: ${d.message}` : d.message);
    this.name = 'ParseError';
    this.diagnostic = d;
  }
}
