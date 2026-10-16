/**
 * Intel HEX parser (I8HEX / I16HEX / I32HEX), operating directly on file bytes.
 *
 * Address semantics follow the Intel specification:
 *   after 04 (ELA): address = (ULBA << 16) + offset + i, modulo 2^32
 *   after 02 (ESA): address = (USBA << 4) + ((offset + i) mod 65536)
 * A 02 record replaces any earlier 04 base and vice versa. Python intelhex does
 * not wrap (see its FIXME); srec_cat and objcopy are used as second oracles.
 *
 * micro:bit Universal Hex (https://tech.microbit.org/software/spec-universal-hex/) packs
 * one image per board into one file using record types 0x0A–0x0E: 0A Block Start (board
 * ID), 0B Block End, 0C Padded Data and 0E Other Data (both ignored), 0D Custom Data (data
 * for the current block's board). Only the selected board's data records are applied.
 */
import { ParseError } from './diagnostics';
import { hex } from './format';
import {
  CH_CR,
  CH_LF,
  CH_SP,
  CH_TAB,
  HEX_LUT,
  ParseContext,
  countBreaks,
  describeChar,
  lineEndingOf,
  sniffForeign,
  type ParseOptions,
  type ParseResult,
  type StartAddress,
  type UniversalBoard,
} from './parse-common';
import { universalBoardName } from './universal';

export { universalBoardName };

const COLON = 58;
const TWO32 = 0x1_0000_0000;

export function parseIntelHex(buf: Uint8Array, opts: ParseOptions = {}): ParseResult {
  const ctx = new ParseContext(opts);
  const n = buf.length;
  const lut = HEX_LUT;
  const rec = new Uint8Array(256 + 5);

  let pos = 0;
  if (n >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) pos = 3; // UTF-8 BOM

  let line = 1;
  let crlf = 0;
  let lf = 0;
  let cr = 0;

  let segmentMode = false; // true after an 02 record, false after 04
  let base = 0;
  let sawEof = false;
  let sawRecord = false;
  let concatenated = 0;
  let startImage = -1;
  let ignoredRecordLines = 0;
  let start: StartAddress | null = null;
  let total = 0;
  let dataRecords = 0;
  let minLen = Infinity;
  let maxLen = 0;
  const byType: Record<string, number> = {};
  // Universal Hex: board of the current block (-1 before any Block Start record).
  let uhBlock = -1;
  let uhSelected = opts.universalBoard ?? -1;
  const uhBytes = new Map<number, number>();

  const foreign = sniffForeign(buf.subarray(pos));
  if (foreign) {
    throw new ParseError({
      severity: 'error',
      code: foreign === 'a binary file' ? 'binary' : 'not-hex',
      message: `This is ${foreign}, not an Intel HEX file.`,
    });
  }

  while (pos < n) {
    const c = buf[pos];
    if (c === CH_LF) {
      lf++;
      line++;
      pos++;
      continue;
    }
    if (c === CH_CR) {
      if (pos + 1 < n && buf[pos + 1] === CH_LF) {
        crlf++;
        pos += 2;
      } else {
        cr++;
        pos++;
      }
      line++;
      continue;
    }
    if (c === CH_SP || c === CH_TAB || c === 0x1a /* Ctrl-Z EOF marker */) {
      pos++;
      continue;
    }

    // A non-blank line. Find its end and trim trailing whitespace.
    const lineStart = lineStartOf(buf, pos);
    let end = pos;
    while (end < n && buf[end] !== CH_LF && buf[end] !== CH_CR) end++;
    let trimEnd = end;
    while (trimEnd > pos && (buf[trimEnd - 1] === CH_SP || buf[trimEnd - 1] === CH_TAB)) trimEnd--;
    const col = (p: number) => p - lineStart + 1;

    if (sawEof) {
      if (opts.includeAfterEof && c === COLON) {
        // Concatenated image: start afresh with a linear base of 0.
        sawEof = false;
        segmentMode = false;
        base = 0;
        concatenated++;
        ctx.info({ code: 'after-eof', message: `A further image starts after the end-of-file record (image ${concatenated + 1}).`, line });
      } else {
        // Keep the line count and line-ending statistics complete.
        const rest = countBreaks(buf, pos);
        const more = rest.crlf + rest.lf + rest.cr + (buf[n - 1] === CH_LF || buf[n - 1] === CH_CR ? 0 : 1);
        if (c === COLON) ignoredRecordLines = more;
        ctx.warn({
          code: 'after-eof',
          message:
            c === COLON
              ? `The file continues after its end-of-file record: ${more.toLocaleString('en-US')} more lines of records are ignored. It may be several HEX files concatenated.`
              : 'Content after the end-of-file record is ignored.',
          line,
          column: col(pos),
        });
        crlf += rest.crlf;
        lf += rest.lf;
        cr += rest.cr;
        line += rest.crlf + rest.lf + rest.cr;
        break;
      }
    }

    if (c !== COLON) {
      if (!sawRecord && total === 0 && looksLikeSrec(buf, pos)) {
        throw new ParseError({
          severity: 'error',
          code: 'not-hex',
          message: 'This looks like a Motorola S-record file, not Intel HEX.',
          line,
        });
      }
      ctx.error({
        code: 'start-code',
        message: `Expected ':' at the start of a record but found ${describeChar(c)}.`,
        line,
        column: col(pos),
        span: trimEnd - pos,
      });
      pos = end;
      continue;
    }

    sawRecord = true;
    total++;
    const digits = trimEnd - (pos + 1);

    // Validate characters first so the column points at the bad one.
    let bad = -1;
    for (let p = pos + 1; p < trimEnd; p++) {
      if (lut[buf[p]] < 0) {
        bad = p;
        break;
      }
    }
    if (bad >= 0) {
      ctx.error({
        code: 'hex-digit',
        message: `${describeChar(buf[bad])} is not a hex digit.`,
        line,
        column: col(bad),
        span: 1,
      });
      pos = end;
      continue;
    }
    if (digits < 10) {
      ctx.error({
        code: 'too-short',
        message: `Record is ${digits} hex digits long; the shortest valid record is 10 (count, address, type, checksum).`,
        line,
        column: col(pos),
        span: trimEnd - pos,
      });
      pos = end;
      continue;
    }
    if (digits & 1) {
      ctx.error({
        code: 'odd-digits',
        message: `Record has an odd number of hex digits (${digits}).`,
        line,
        column: col(trimEnd - 1),
        span: 1,
      });
      pos = end;
      continue;
    }

    const count = (lut[buf[pos + 1]] << 4) | lut[buf[pos + 2]];
    const expectedDigits = 2 * (count + 5);
    if (digits !== expectedDigits) {
      ctx.error({
        code: 'length-mismatch',
        message:
          `Byte count is ${count} (0x${hex(count, 2)}), so the record should have ${expectedDigits} hex digits, ` +
          `but it has ${digits}.`,
        line,
        column: col(pos + 1),
        span: 2,
      });
      pos = end;
      continue;
    }

    let sum = 0;
    for (let k = 0, p = pos + 1; k < count + 5; k++, p += 2) {
      const v = (lut[buf[p]] << 4) | lut[buf[p + 1]];
      rec[k] = v;
      sum += v;
    }
    const type = rec[3];
    const offset = (rec[1] << 8) | rec[2];
    const typeKey = hex(type, 2);
    byType[typeKey] = (byType[typeKey] ?? 0) + 1;

    if ((sum & 0xff) !== 0) {
      const stored = rec[count + 4];
      const expected = (stored - sum) & 0xff; // value that would make the sum 0
      ctx.error({
        code: 'checksum',
        message: `Checksum is 0x${hex(stored, 2)} but the record adds up to 0x${hex(expected, 2)}.`,
        line,
        column: col(trimEnd - 2),
        span: 2,
      });
      // Lenient mode: still apply data records so a damaged file can be inspected.
      if (type !== 0) {
        pos = end;
        continue;
      }
    }

    // Universal Hex: data records of other boards are counted but not applied.
    if ((type === 0x00 || type === 0x0d) && uhBlock >= 0) {
      uhBytes.set(uhBlock, (uhBytes.get(uhBlock) ?? 0) + count);
      if (uhBlock !== uhSelected) {
        pos = end;
        continue;
      }
    }

    // Custom Data (0D) inside a Universal Hex block is ordinary data for that block's board.
    switch (type === 0x0d && uhBlock >= 0 ? 0x00 : type) {
      case 0x00: {
        dataRecords++;
        if (count < minLen) minLen = count;
        if (count > maxLen) maxLen = count;
        if (count === 0) break;
        const data = rec.subarray(4, 4 + count);
        if (segmentMode) {
          const first = Math.min(count, 0x10000 - offset);
          ctx.write(base + offset, data.subarray(0, first), line);
          if (first < count) {
            ctx.warn({
              code: 'address-wrap',
              message: `Record crosses a 64 KiB segment boundary; ${count - first} bytes wrap to 0x${hex(base, 8)} as the specification requires.`,
              line,
              address: base,
              endAddress: base + (count - first),
            });
            ctx.write(base, data.subarray(first), line);
          }
        } else {
          const a = base + offset;
          const first = Math.min(count, TWO32 - a);
          ctx.write(a, data.subarray(0, first), line);
          if (first < count) {
            ctx.warn({
              code: 'address-wrap',
              message: `Record crosses the top of the 4 GiB address space; ${count - first} bytes wrap to 0x00000000.`,
              line,
              address: 0,
              endAddress: count - first,
            });
            ctx.write(0, data.subarray(first), line);
          }
        }
        break;
      }
      case 0x01:
        if (count !== 0) {
          ctx.error({ code: 'record-length', message: `End-of-file record must have no data (byte count is ${count}).`, line, column: col(pos + 1), span: 2 });
        }
        if (offset !== 0) addressFieldWarning(ctx, line, col(pos + 3), 'end-of-file');
        sawEof = true;
        break;
      case 0x02:
      case 0x04: {
        const name = type === 0x02 ? 'Extended Segment Address' : 'Extended Linear Address';
        if (count !== 2) {
          ctx.error({ code: 'record-length', message: `${name} record must carry 2 data bytes (has ${count}).`, line, column: col(pos + 1), span: 2 });
          break;
        }
        if (offset !== 0) addressFieldWarning(ctx, line, col(pos + 3), name);
        const v = (rec[4] << 8) | rec[5];
        segmentMode = type === 0x02;
        base = type === 0x02 ? v * 16 : v * 0x10000;
        break;
      }
      case 0x03:
      case 0x05: {
        const name = type === 0x03 ? 'Start Segment Address' : 'Start Linear Address';
        if (count !== 4) {
          ctx.error({ code: 'record-length', message: `${name} record must carry 4 data bytes (has ${count}).`, line, column: col(pos + 1), span: 2 });
          break;
        }
        if (offset !== 0) addressFieldWarning(ctx, line, col(pos + 3), name);
        // In concatenated files every image carries its own start record; the first image's
        // entry point (usually the bootloader) is kept and later ones are not "duplicates".
        if (start && startImage !== concatenated) break;
        if (uhBlock >= 0 && uhBlock !== uhSelected) break;
        if (start) {
          ctx.warn({ code: 'duplicate-start', message: 'More than one start-address record; the last one is used.', line });
        }
        startImage = concatenated;
        start =
          type === 0x03
            ? { kind: 'segment', cs: (rec[4] << 8) | rec[5], ip: (rec[6] << 8) | rec[7] }
            : { kind: 'linear', address: rec[4] * 0x1000000 + ((rec[5] << 16) | (rec[6] << 8) | rec[7]) };
        break;
      }
      case 0x0a: {
        if (count < 2) {
          ctx.error({ code: 'record-length', message: `Block Start record must carry a 2-byte board ID (has ${count} bytes).`, line, column: col(pos + 1), span: 2 });
          break;
        }
        uhBlock = (rec[4] << 8) | rec[5];
        if (uhSelected < 0) uhSelected = uhBlock;
        if (!uhBytes.has(uhBlock)) uhBytes.set(uhBlock, 0);
        break;
      }
      case 0x0b:
      case 0x0c:
      case 0x0e:
        // Block End / Padded Data / Other Data: structure and padding, no image content.
        if (uhBlock < 0) unknownType(ctx, typeKey, line, col(pos + 7));
        break;
      default:
        unknownType(ctx, typeKey, line, col(pos + 7));
    }

    pos = end;
  }

  if (!sawEof && sawRecord) {
    ctx.warn({ code: 'no-eof', message: 'The file has no end-of-file record (:00000001FF). It may be truncated.' });
  }

  let universal: ParseResult['universal'] = null;
  if (uhBytes.size) {
    const boards: UniversalBoard[] = [...uhBytes].map(([id, bytes]) => ({ id, bytes }));
    universal = { boards, board: uhSelected };
    const list = boards.map((b) => `0x${hex(b.id, 4)} (${universalBoardName(b.id)}, ${b.bytes.toLocaleString('en-US')} bytes)`).join(', ');
    if (!uhBytes.has(uhSelected)) {
      ctx.warn({ code: 'universal-board', message: `Board 0x${hex(uhSelected, 4)} is not in this Universal Hex; it contains ${list}.` });
    } else {
      ctx.info({
        code: 'universal-hex',
        message: `micro:bit Universal Hex with ${boards.length} image${boards.length === 1 ? '' : 's'}: ${list}. Showing board 0x${hex(uhSelected, 4)}.`,
      });
    }
  }

  const image = ctx.builder.finalize();
  // (A missing Universal Hex board has already been reported, with the boards there are.)
  if (image.isEmpty && !(universal && !uhBytes.has(uhSelected))) {
    ctx.warn({ code: 'empty', message: sawRecord ? 'The file contains no data records.' : 'The file is empty.' });
  }

  return {
    format: 'ihex',
    image,
    diagnostics: ctx.diagnostics,
    errorCount: ctx.errorCount,
    warningCount: ctx.warningCount,
    start,
    header: null,
    records: {
      total,
      data: dataRecords,
      byType,
      minDataLength: minLen === Infinity ? 0 : minLen,
      maxDataLength: maxLen,
    },
    lines: countLines(line, buf),
    lineEnding: lineEndingOf(crlf, lf, cr),
    sawEof,
    overlapBytes: ctx.overlapBytes,
    concatenated,
    ignoredRecordLines,
    universal,
  };
}

function unknownType(ctx: ParseContext, typeKey: string, line: number, column: number): void {
  ctx.warn({ code: 'record-type', message: `Unknown record type 0x${typeKey}; the record is skipped.`, line, column, span: 2 });
}

function addressFieldWarning(ctx: ParseContext, line: number, column: number, name: string): void {
  ctx.warn({
    code: 'address-field',
    message: `The address field of a ${name} record should be 0000; it is ignored.`,
    line,
    column,
    span: 4,
  });
}

function lineStartOf(buf: Uint8Array, pos: number): number {
  let p = pos;
  while (p > 0 && buf[p - 1] !== CH_LF && buf[p - 1] !== CH_CR) p--;
  return p;
}

/** `line` counts line *starts* seen; a trailing newline does not start a new line. */
function countLines(line: number, buf: Uint8Array): number {
  if (buf.length === 0) return 0;
  const last = buf[buf.length - 1];
  return last === CH_LF || last === CH_CR ? line - 1 : line;
}

function looksLikeSrec(buf: Uint8Array, pos: number): boolean {
  return (buf[pos] === 83 || buf[pos] === 115) && pos + 1 < buf.length && buf[pos + 1] >= 48 && buf[pos + 1] <= 57;
}
