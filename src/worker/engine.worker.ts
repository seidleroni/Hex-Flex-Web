/// <reference lib="webworker" />
/**
 * Background engine: parsing, diffing, searching. Parsed images are cached per
 * document id so diff/search/strings never re-transfer image data.
 */
import { parseFirmware } from '../core/parse';
import { ParseError } from '../core/diagnostics';
import { MemoryImage } from '../core/image';
import { writeIntelHex } from '../core/write';
import { byteStats, computeBlocks, computePayload } from '../core/analyze';
import { CRC_SPECS, Crc } from '../core/checksum';
import { diffImages } from '../core/diff';
import { classifyRegions, detectArch } from '../core/classify';
import { extractStrings, findAll, parseHexPattern, textPattern } from '../core/search';
import type { Request, Response } from './protocol';

declare const self: DedicatedWorkerGlobalScope;

const images = new Map<number, MemoryImage>();

/**
 * Warm the JIT: parse and analyse a small synthetic image once at startup (the worker
 * is created at idle time), so the user's first file runs optimised code.
 */
setTimeout(() => {
  const n = 64 * 1024;
  const bytes = new Uint8Array(n);
  for (let i = 0; i < n; i++) bytes[i] = (i * 2654435761) >>> 24;
  const image = new MemoryImage([{ start: 0x0800_0000, bytes, mask: null, defined: n }]);
  const text = new TextEncoder().encode(writeIntelHex(image, { recordSize: 32, eol: String.fromCharCode(13, 10) }));
  for (let k = 0; k < 3; k++) {
    const r = parseFirmware(text);
    computeBlocks(r.image);
    computePayload(r.image);
    byteStats(r.image);
    new Crc(CRC_SPECS[0]).update(bytes).digest();
  }
}, 0);

function post(msg: Response, transfer: Transferable[] = []): void {
  self.postMessage(msg, transfer);
}

async function sha256(data: Uint8Array): Promise<string | null> {
  try {
    const d = await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>);
    return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return null; // insecure context (e.g. file://)
  }
}

self.onmessage = async (ev: MessageEvent<Request>) => {
  const m = ev.data;
  try {
    switch (m.kind) {
      case 'parse': {
        const t0 = performance.now();
        let r;
        try {
          r = parseFirmware(m.raw, { lenient: m.lenient, includeAfterEof: m.includeAfterEof, universalBoard: m.universalBoard });
        } catch (e) {
          if (e instanceof ParseError) {
            post({ kind: 'parsed', id: m.id, ok: false, error: e.diagnostic, raw: m.raw }, [m.raw.buffer]);
            return;
          }
          throw e;
        }
        const parseMs = performance.now() - t0;
        images.set(m.doc, r.image);
        // SHA-256 of the file blocks this thread (~5 ms/MB in Chrome), so reply first; the raw
        // bytes stay here and travel back with the hash in a follow-up message.
        const crc = new Crc(CRC_SPECS[0]);
        for (const run of r.image.runs()) crc.update(run.bytes);
        // Copy extents for the main thread (the worker keeps its own for diff/search).
        const extents = r.image.extents.map((x) => ({
          start: x.start,
          bytes: x.bytes.slice(),
          mask: x.mask ? x.mask.slice() : null,
          defined: x.defined,
        }));
        const transfer: Transferable[] = [];
        for (const x of extents) {
          transfer.push(x.bytes.buffer);
          if (x.mask) transfer.push(x.mask.buffer);
        }
        post(
          {
            kind: 'parsed',
            id: m.id,
            ok: true,
            payload: {
              format: r.format,
              extents,
              diagnostics: r.diagnostics,
              errorCount: r.errorCount,
              warningCount: r.warningCount,
              start: r.start,
              header: r.header,
              records: r.records,
              lines: r.lines,
              lineEnding: r.lineEnding,
              sawEof: r.sawEof,
              overlapBytes: r.overlapBytes,
              concatenated: r.concatenated,
              ignoredRecordLines: r.ignoredRecordLines,
              universal: r.universal,
              blocks: computeBlocks(r.image),
              payload: computePayload(r.image),
              stats: byteStats(r.image),
              runCount: r.image.runCount,
              imageCrc32: crc.digest(),
              fileSha256: null,
              parseMs,
              raw: new Uint8Array(0),
            },
          },
          transfer,
        );
        const raw = m.raw;
        setTimeout(async () => {
          const sha = await sha256(raw);
          post({ kind: 'hashed', id: 0, doc: m.doc, sha256: sha, raw }, [raw.buffer]);
        }, 0);
        return;
      }
      case 'diff': {
        const a = images.get(m.a);
        const b = images.get(m.b);
        if (!a || !b) throw new Error('diff: document not loaded in worker');
        const t0 = performance.now();
        const d = diffImages(a, b, { pad: m.pad, regionGap: m.regionGap });
        const ms = performance.now() - t0;
        const t1 = performance.now();
        const arch = detectArch(a, b);
        const infos = classifyRegions(a, b, d.regions, { arch });
        const classifyMs = performance.now() - t1;
        const n = d.spans.length;
        const starts = d.spans.starts.slice(0, n);
        const ends = d.spans.ends.slice(0, n);
        const kinds = d.spans.kinds.slice(0, n);
        post(
          { kind: 'diffed', id: m.id, payload: { stats: d.stats, starts, ends, kinds, regions: d.regions, infos, arch, ms, classifyMs } },
          [starts.buffer, ends.buffer, kinds.buffer],
        );
        return;
      }
      case 'search': {
        const img = images.get(m.doc);
        if (!img) throw new Error('search: document not loaded in worker');
        const pattern = m.hex !== undefined ? parseHexPattern(m.hex) : textPattern(m.text ?? '', m.caseFold);
        if (!pattern || pattern.bytes.length === 0) {
          post({ kind: 'searched', id: m.id, matches: new Float64Array(0), patternLength: 0, error: 'Not a valid hex pattern' });
          return;
        }
        const matches = Float64Array.from(findAll(img, pattern, m.max, !!m.caseFold && m.text !== undefined));
        post({ kind: 'searched', id: m.id, matches, patternLength: pattern.bytes.length }, [matches.buffer]);
        return;
      }
      case 'strings': {
        const img = images.get(m.doc);
        if (!img) throw new Error('strings: document not loaded in worker');
        post({ kind: 'strings', id: m.id, strings: extractStrings(img, m.minLength) });
        return;
      }
      case 'release':
        images.delete(m.doc);
        post({ kind: 'released', id: m.id });
        return;
    }
  } catch (e) {
    post({ kind: 'error', id: m.id, message: e instanceof Error ? e.message : String(e) });
  }
};
