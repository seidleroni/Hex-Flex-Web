/** A loaded firmware file and everything derived from it. Immutable after load. */
import { MemoryImage } from '../core/image';
import type { Diagnostic } from '../core/diagnostics';
import type { ParsedPayload } from '../worker/protocol';
import { parseInWorker, releaseInWorker } from './engine';

export interface Doc extends Omit<ParsedPayload, 'extents'> {
  id: number;
  name: string;
  fileSize: number;
  lastModified: number;
  image: MemoryImage;
  lenient: boolean;
  includeAfterEof: boolean;
  loadMs: number;
}

export interface LoadFailure {
  name: string;
  fileSize: number;
  error: Diagnostic;
  raw: Uint8Array;
  /** The bytes, so the user can retry in lenient mode. */
  retry: () => Promise<Doc | LoadFailure>;
}

let nextDoc = 1;

export function isDoc(x: Doc | LoadFailure): x is Doc {
  return 'image' in x;
}

export interface LoadOptions {
  lenient?: boolean;
  includeAfterEof?: boolean;
  /** micro:bit Universal Hex board to show (default: the first in the file). */
  universalBoard?: number;
}

export async function loadBytes(name: string, bytes: Uint8Array, lastModified = Date.now(), opts: LoadOptions = {}): Promise<Doc | LoadFailure> {
  const lenient = !!opts.lenient;
  const id = nextDoc++;
  const t0 = performance.now();
  const fileSize = bytes.length;
  // Keep a copy for lenient retry; the original buffer is transferred to the worker.
  performance.mark('hf:read');
  const r = await parseInWorker(id, bytes, lenient, !!opts.includeAfterEof, opts.universalBoard);
  if (!r.ok) {
    const raw = r.raw;
    return {
      name,
      fileSize,
      error: r.error,
      raw,
      retry: () => loadBytes(name, raw.slice(), lastModified, { ...opts, lenient: true }),
    };
  }
  const { extents, ...rest } = r.payload;
  return {
    ...rest,
    id,
    name,
    fileSize,
    lastModified,
    image: new MemoryImage(extents),
    lenient,
    includeAfterEof: !!opts.includeAfterEof,
    loadMs: performance.now() - t0,
  };
}

export async function loadFile(file: File, opts: LoadOptions = {}): Promise<Doc | LoadFailure> {
  const buf = new Uint8Array(await file.arrayBuffer());
  return loadBytes(file.name, buf, file.lastModified, opts);
}

export function closeDoc(doc: Doc | null | undefined): void {
  if (doc) releaseInWorker(doc.id);
}

/** Text of 1-based line `n` of the raw file (for showing errors in context). */
export function sourceLine(raw: Uint8Array, n: number): string | null {
  let line = 1;
  let i = 0;
  if (raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) i = 3;
  let start = i;
  for (; i < raw.length && line < n; i++) {
    const c = raw[i];
    if (c === 10 || c === 13) {
      if (c === 13 && raw[i + 1] === 10) i++;
      line++;
      start = i + 1;
    }
  }
  if (line !== n) return null;
  let end = start;
  while (end < raw.length && raw[end] !== 10 && raw[end] !== 13 && end - start < 600) end++;
  let s = '';
  for (let k = start; k < end; k++) s += String.fromCharCode(raw[k]);
  return s;
}
