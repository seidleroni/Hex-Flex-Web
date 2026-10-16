/** File-level (non-byte) differences between two documents: the things a byte diff misses. */
import type { Doc } from './doc';
import { addr, hex, size } from '../core/format';

export interface MetaRow {
  label: string;
  a: string;
  b: string;
  same: boolean;
  /** Differences that matter even when the images are identical. */
  important?: boolean;
}

function startText(d: Doc): string {
  if (!d.start) return 'none';
  return d.start.kind === 'linear' ? addr(d.start.address) : `${hex(d.start.cs, 4)}:${hex(d.start.ip, 4)}`;
}

export function compareMeta(a: Doc, b: Doc, hashes: Record<number, string> = {}): MetaRow[] {
  const rows: MetaRow[] = [];
  const add = (label: string, va: string, vb: string, important = false) => rows.push({ label, a: va, b: vb, same: va === vb, important });
  add('Start address', startText(a), startText(b), true);
  add('End-of-file record', a.sawEof ? 'present' : 'missing', b.sawEof ? 'present' : 'missing', true);
  add('Format', a.format, b.format);
  add('Data', size(a.image.size), size(b.image.size));
  add('Range', a.image.isEmpty ? '—' : `${addr(a.image.start)}–${addr(a.image.end - 1)}`, b.image.isEmpty ? '—' : `${addr(b.image.start)}–${addr(b.image.end - 1)}`);
  add('Blocks', String(a.blocks.length), String(b.blocks.length));
  add('CRC-32 (image)', hex(a.imageCrc32), hex(b.imageCrc32));
  add('Records', a.records.total.toLocaleString(), b.records.total.toLocaleString());
  add('Record size', `${a.records.maxDataLength}`, `${b.records.maxDataLength}`);
  add('Line endings', a.lineEnding, b.lineEnding);
  add('Problems', `${a.errorCount + a.warningCount}`, `${b.errorCount + b.warningCount}`, true);
  if (a.header || b.header) add('S0 header', a.header ?? '—', b.header ?? '—');
  const ha = hashes[a.id] ?? a.fileSha256;
  const hb = hashes[b.id] ?? b.fileSha256;
  add('File SHA-256', ha?.slice(0, 12) ?? '…', hb?.slice(0, 12) ?? '…');
  return rows;
}
