/**
 * Motorola S-record parser (S19 / S28 / S37).
 *   S0 header · S1/S2/S3 data (16/24/32-bit address) · S5/S6 record count ·
 *   S7/S8/S9 start address (terminates the file).
 * Checksum = one's complement of the low byte of (count + address + data).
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
} from './parse-common';

/** Address size in bytes per record type; -1 = reserved. */
const ADDR_BYTES = [2, 2, 3, 4, -1, 2, 3, 4, 3, 2];

export function parseSrec(buf: Uint8Array, opts: ParseOptions = {}): ParseResult {
  const ctx = new ParseContext(opts);
  const n = buf.length;
  const lut = HEX_LUT;
  const rec = new Uint8Array(256);

  let pos = 0;
  if (n >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) pos = 3;

  const foreign = sniffForeign(buf.subarray(pos));
  if (foreign) {
    throw new ParseError({
      severity: 'error',
      code: foreign === 'a binary file' ? 'binary' : 'not-hex',
      message: `This is ${foreign}, not an S-record file.`,
    });
  }

  let line = 1;
  let crlf = 0;
  let lf = 0;
  let cr = 0;
  let sawEof = false;
  let sawRecord = false;
  let concatenated = 0;
  let ignoredRecordLines = 0;
  let start: StartAddress | null = null;
  let header: string | null = null;
  let total = 0;
  let dataRecords = 0;
  let minLen = Infinity;
  let maxLen = 0;
  let countRecord: { value: number; line: number } | null = null;
  const byType: Record<string, number> = {};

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
    if (c === CH_SP || c === CH_TAB || c === 0x1a) {
      pos++;
      continue;
    }

    let lineStart = pos;
    while (lineStart > 0 && buf[lineStart - 1] !== CH_LF && buf[lineStart - 1] !== CH_CR) lineStart--;
    let end = pos;
    while (end < n && buf[end] !== CH_LF && buf[end] !== CH_CR) end++;
    let trimEnd = end;
    while (trimEnd > pos && (buf[trimEnd - 1] === CH_SP || buf[trimEnd - 1] === CH_TAB)) trimEnd--;
    const col = (p: number) => p - lineStart + 1;

    if (sawEof) {
      if (opts.includeAfterEof && (c === 83 || c === 115)) {
        sawEof = false;
        concatenated++;
        ctx.info({ code: 'after-eof', message: `A further image starts after the termination record (image ${concatenated + 1}).`, line });
      } else {
        const rest = countBreaks(buf, pos);
        const more = rest.crlf + rest.lf + rest.cr + (buf[n - 1] === CH_LF || buf[n - 1] === CH_CR ? 0 : 1);
        const records = c === 83 || c === 115;
        if (records) ignoredRecordLines = more;
        ctx.warn({
          code: 'after-eof',
          message: records
            ? `The file continues after its termination record: ${more.toLocaleString('en-US')} more lines of records are ignored. It may be several S-record files concatenated.`
            : 'Content after the termination record is ignored.',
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

    if (c !== 83 && c !== 115) {
      if (!sawRecord && c === 58) {
        throw new ParseError({ severity: 'error', code: 'not-hex', message: 'This looks like an Intel HEX file, not S-records.', line });
      }
      ctx.error({ code: 'start-code', message: `Expected 'S' at the start of a record but found ${describeChar(c)}.`, line, column: col(pos), span: trimEnd - pos });
      pos = end;
      continue;
    }
    sawRecord = true;
    total++;

    const typeCh = pos + 1 < trimEnd ? buf[pos + 1] : 0;
    const type = typeCh >= 48 && typeCh <= 57 ? typeCh - 48 : -1;
    if (type < 0 || ADDR_BYTES[type] < 0) {
      ctx.error({ code: 'record-type', message: `Unknown record type ${typeCh ? describeChar(typeCh) : '(missing)'}.`, line, column: col(pos + 1), span: 1 });
      pos = end;
      continue;
    }
    const key = 'S' + type;
    byType[key] = (byType[key] ?? 0) + 1;

    let bad = -1;
    for (let p = pos + 2; p < trimEnd; p++) {
      if (lut[buf[p]] < 0) {
        bad = p;
        break;
      }
    }
    if (bad >= 0) {
      ctx.error({ code: 'hex-digit', message: `${describeChar(buf[bad])} is not a hex digit.`, line, column: col(bad), span: 1 });
      pos = end;
      continue;
    }
    const digits = trimEnd - (pos + 2);
    const addrBytes = ADDR_BYTES[type];
    if (digits < 2 + 2 * (addrBytes + 1)) {
      ctx.error({ code: 'too-short', message: `S${type} record is too short (${digits} hex digits).`, line, column: col(pos), span: trimEnd - pos });
      pos = end;
      continue;
    }
    if (digits & 1) {
      ctx.error({ code: 'odd-digits', message: `Record has an odd number of hex digits (${digits}).`, line, column: col(trimEnd - 1), span: 1 });
      pos = end;
      continue;
    }
    const count = (lut[buf[pos + 2]] << 4) | lut[buf[pos + 3]];
    if (digits !== 2 + 2 * count) {
      ctx.error({
        code: 'length-mismatch',
        message: `Byte count is ${count} (0x${hex(count, 2)}), so the record should have ${2 + 2 * count} hex digits after the type, but it has ${digits}.`,
        line,
        column: col(pos + 2),
        span: 2,
      });
      pos = end;
      continue;
    }
    if (count < addrBytes + 1) {
      ctx.error({ code: 'too-short', message: `Byte count ${count} is too small for an S${type} record.`, line, column: col(pos + 2), span: 2 });
      pos = end;
      continue;
    }

    let sum = count;
    for (let k = 0, p = pos + 4; k < count; k++, p += 2) {
      const v = (lut[buf[p]] << 4) | lut[buf[p + 1]];
      rec[k] = v;
      if (k < count - 1) sum += v;
    }
    const stored = rec[count - 1];
    const expected = 0xff - (sum & 0xff);
    const checksumOk = stored === expected;
    if (!checksumOk) {
      ctx.error({ code: 'checksum', message: `Checksum is 0x${hex(stored, 2)} but should be 0x${hex(expected, 2)}.`, line, column: col(trimEnd - 2), span: 2 });
    }

    let address = 0;
    for (let k = 0; k < addrBytes; k++) address = address * 256 + rec[k];
    const data = rec.subarray(addrBytes, count - 1);

    switch (type) {
      case 0:
        if (checksumOk) header = decodeHeader(data);
        break;
      case 1:
      case 2:
      case 3:
        dataRecords++;
        if (data.length < minLen) minLen = data.length;
        if (data.length > maxLen) maxLen = data.length;
        if (data.length) ctx.write(address, data, line);
        break;
      case 5:
      case 6:
        if (checksumOk) countRecord = { value: address, line };
        break;
      case 7:
      case 8:
      case 9:
        if (checksumOk) start = { kind: 'linear', address };
        sawEof = true;
        break;
    }
    pos = end;
  }

  if (countRecord && countRecord.value !== dataRecords) {
    ctx.warn({
      code: 'record-count',
      message: `Record-count record says ${countRecord.value} data records, but the file has ${dataRecords}.`,
      line: countRecord.line,
    });
  }
  if (!sawEof && sawRecord) {
    ctx.warn({ code: 'no-eof', message: 'The file has no termination record (S7/S8/S9). It may be truncated.' });
  }
  const image = ctx.builder.finalize();
  if (image.isEmpty) {
    ctx.warn({ code: 'empty', message: sawRecord ? 'The file contains no data records.' : 'The file is empty.' });
  }

  return {
    format: 'srec',
    image,
    diagnostics: ctx.diagnostics,
    errorCount: ctx.errorCount,
    warningCount: ctx.warningCount,
    start,
    header,
    records: { total, data: dataRecords, byType, minDataLength: minLen === Infinity ? 0 : minLen, maxDataLength: maxLen },
    lines: buf.length === 0 ? 0 : buf[buf.length - 1] === CH_LF || buf[buf.length - 1] === CH_CR ? line - 1 : line,
    lineEnding: lineEndingOf(crlf, lf, cr),
    sawEof,
    overlapBytes: ctx.overlapBytes,
    concatenated,
    ignoredRecordLines,
    universal: null,
  };
}

function decodeHeader(data: Uint8Array): string {
  let s = '';
  for (const b of data) {
    if (b === 0) break;
    s += b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.';
  }
  return s;
}
