/** Promise-based client for the background engine worker. */
import EngineWorker from '../worker/engine.worker.ts?worker';
import type { DiffPayload, ParsedPayload, Request, Response } from '../worker/protocol';
import type { Diagnostic } from '../core/diagnostics';
import type { FoundString } from '../core/search';

type Pending = { resolve: (r: Response) => void; reject: (e: Error) => void };

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, Pending>();
const hashListeners = new Set<(doc: number, sha256: string | null, raw: Uint8Array) => void>();

/** Subscribe to file hashes that arrive after parsing. */
export function onHashed(fn: (doc: number, sha256: string | null, raw: Uint8Array) => void): () => void {
  hashListeners.add(fn);
  return () => hashListeners.delete(fn);
}

function getWorker(): Worker {
  if (worker) return worker;
  worker = new EngineWorker();
  worker.onmessage = (ev: MessageEvent<Response>) => {
    if (ev.data.kind === 'hashed') {
      for (const fn of hashListeners) fn(ev.data.doc, ev.data.sha256, ev.data.raw);
      return;
    }
    const p = pending.get(ev.data.id);
    if (!p) return;
    pending.delete(ev.data.id);
    if (ev.data.kind === 'error') p.reject(new Error(ev.data.message));
    else p.resolve(ev.data);
  };
  worker.onerror = (ev) => {
    const err = new Error(ev.message || 'Engine worker crashed');
    for (const p of pending.values()) p.reject(err);
    pending.clear();
    worker = null;
  };
  return worker;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

function call(req: DistributiveOmit<Request, 'id'>, transfer: Transferable[] = []): Promise<Response> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    getWorker().postMessage({ ...req, id }, transfer);
  });
}

/** Start the worker ahead of time (idle) so the first file opens without loading a script. */
export function warmUp(): void {
  const start = () => getWorker();
  if ('requestIdleCallback' in window) requestIdleCallback(start, { timeout: 1500 });
  else setTimeout(start, 200);
}

export type ParseOutcome = { ok: true; payload: ParsedPayload } | { ok: false; error: Diagnostic; raw: Uint8Array };

export async function parseInWorker(doc: number, raw: Uint8Array, lenient: boolean, includeAfterEof = false, universalBoard?: number): Promise<ParseOutcome> {
  const r = await call({ kind: 'parse', doc, raw, lenient, includeAfterEof, universalBoard }, [raw.buffer]);
  if (r.kind !== 'parsed') throw new Error('unexpected response');
  return r.ok ? { ok: true, payload: r.payload } : { ok: false, error: r.error, raw: r.raw };
}

export async function diffInWorker(a: number, b: number, pad: number | null, regionGap: number): Promise<DiffPayload> {
  const r = await call({ kind: 'diff', a, b, pad, regionGap });
  if (r.kind !== 'diffed') throw new Error('unexpected response');
  return r.payload;
}

export async function searchInWorker(
  doc: number,
  q: { hex?: string; text?: string; caseFold?: boolean },
  max = 100_000,
): Promise<{ matches: Float64Array; patternLength: number; error?: string }> {
  const r = await call({ kind: 'search', doc, ...q, max });
  if (r.kind !== 'searched') throw new Error('unexpected response');
  return r;
}

export async function stringsInWorker(doc: number, minLength: number): Promise<FoundString[]> {
  const r = await call({ kind: 'strings', doc, minLength });
  if (r.kind !== 'strings') throw new Error('unexpected response');
  return r.strings;
}

export function releaseInWorker(doc: number): void {
  if (worker) void call({ kind: 'release', doc });
}
