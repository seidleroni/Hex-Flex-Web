/** Copy-as formats and file export for a selection. */
import type { MemoryImage } from '../core/image';
import { HEX2, hex } from '../core/format';
import { writeBinary, writeIntelHex, writeSrec } from '../core/write';
import { ImageBuilder } from '../core/image';

export const COPY_LIMIT = 16 * 1024 * 1024;

export type CopyFormat = 'hex' | 'hex-compact' | 'c-array' | 'python' | 'base64' | 'ascii' | 'address';

export const COPY_FORMATS: Array<{ id: CopyFormat; label: string; title: string }> = [
  { id: 'hex', label: 'DE AD BE', title: 'Hex bytes separated by spaces (Ctrl+C)' },
  { id: 'hex-compact', label: 'DEADBE', title: 'Hex bytes without spaces' },
  { id: 'c-array', label: 'C array', title: 'C uint8_t array initialiser' },
  { id: 'python', label: "b'\\x..'", title: 'Python bytes literal' },
  { id: 'base64', label: 'Base64', title: 'Base64' },
  { id: 'ascii', label: 'ASCII', title: 'Printable text, other bytes as dots (Ctrl+Shift+C)' },
];

/**
 * Bytes of [lo, hi] (inclusive). Undefined bytes become `fill` (default 0xFF) and
 * are reported so the caller can warn.
 */
export function selectionBytes(image: MemoryImage, lo: number, hi: number, fill = 0xff): { bytes: Uint8Array; undefinedCount: number } {
  const bytes = writeBinary(image, lo, hi + 1, fill);
  let defined = 0;
  for (const r of image.runs(lo, hi + 1)) defined += r.bytes.length;
  return { bytes, undefinedCount: hi - lo + 1 - defined };
}

export function formatBytes(bytes: Uint8Array, fmt: CopyFormat, start: number): string {
  switch (fmt) {
    case 'hex': {
      const parts = new Array<string>(bytes.length);
      for (let i = 0; i < bytes.length; i++) parts[i] = HEX2[bytes[i]];
      return parts.join(' ');
    }
    case 'hex-compact': {
      let s = '';
      for (let i = 0; i < bytes.length; i++) s += HEX2[bytes[i]];
      return s;
    }
    case 'c-array': {
      const lines: string[] = [];
      for (let i = 0; i < bytes.length; i += 12) {
        lines.push('    ' + Array.from(bytes.subarray(i, i + 12), (b) => '0x' + HEX2[b]).join(', ') + (i + 12 < bytes.length ? ',' : ''));
      }
      return `/* 0x${hex(start)} – 0x${hex(start + bytes.length - 1)} (${bytes.length} bytes) */\nconst uint8_t data_${hex(start)}[${bytes.length}] = {\n${lines.join('\n')}\n};`;
    }
    case 'python': {
      let s = "b'";
      for (const b of bytes) s += '\\x' + HEX2[b].toLowerCase();
      return s + "'";
    }
    case 'base64': {
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(bin);
    }
    case 'ascii': {
      let s = '';
      for (const b of bytes) s += b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : b === 0x0a || b === 0x09 ? String.fromCharCode(b) : '.';
      return s;
    }
    case 'address':
      return '0x' + hex(start);
  }
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fallback for insecure contexts.
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

export function download(name: string, data: Uint8Array | string, type = 'application/octet-stream'): void {
  const blob = new Blob([data as BlobPart], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export type ExportFormat = 'bin' | 'ihex' | 'srec';

/** Export [lo, hi] of an image. Binary fills holes; HEX/S-record keep only defined bytes. */
export function exportRange(image: MemoryImage, lo: number, hi: number, fmt: ExportFormat, baseName: string, fill = 0xff): void {
  const tag = `${hex(lo)}-${hex(hi)}`;
  const stem = baseName.replace(/\.[^.]+$/, '');
  if (fmt === 'bin') {
    download(`${stem}_${tag}.bin`, writeBinary(image, lo, hi + 1, fill));
    return;
  }
  const b = new ImageBuilder();
  for (const r of image.runs(lo, hi + 1)) b.write(r.start, r.bytes);
  const sub = b.finalize();
  if (fmt === 'ihex') download(`${stem}_${tag}.hex`, writeIntelHex(sub, { eol: '\r\n' }), 'text/plain');
  else download(`${stem}_${tag}.srec`, writeSrec(sub, { eol: '\r\n' }), 'text/plain');
}
