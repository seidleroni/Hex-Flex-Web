import type { Extent } from '../core/image';
import type { Diagnostic } from '../core/diagnostics';
import type { Block, ByteStats } from '../core/analyze';
import type { DiffStats, Region } from '../core/diff';
import type { LineEnding, ParseResult, StartAddress } from '../core/parse-common';
import type { FoundString } from '../core/search';
import type { Arch, RegionInfo } from '../core/classify';

export interface ParsedPayload {
  format: 'ihex' | 'srec';
  extents: Extent[];
  diagnostics: Diagnostic[];
  errorCount: number;
  warningCount: number;
  start: StartAddress | null;
  header: string | null;
  records: { total: number; data: number; byType: Record<string, number>; minDataLength: number; maxDataLength: number };
  lines: number;
  lineEnding: LineEnding;
  sawEof: boolean;
  overlapBytes: number;
  concatenated: number;
  ignoredRecordLines: number;
  universal: ParseResult['universal'];
  blocks: Block[];
  payload: Block[];
  stats: ByteStats;
  runCount: number;
  imageCrc32: number;
  fileSha256: string | null;
  parseMs: number;
  /** Empty on success: the raw bytes follow with the 'hashed' message. */
  raw: Uint8Array;
}

export interface DiffPayload {
  stats: DiffStats;
  starts: Float64Array;
  ends: Float64Array;
  kinds: Uint8Array;
  regions: Region[];
  /** Classification per region (moved / fixup / text / edit …). */
  infos: RegionInfo[];
  /** Architecture used for re-link detection. */
  arch: Arch;
  ms: number;
  classifyMs: number;
}

export type Request =
  | { kind: 'parse'; id: number; doc: number; raw: Uint8Array; lenient: boolean; includeAfterEof: boolean; universalBoard?: number }
  | { kind: 'diff'; id: number; a: number; b: number; pad: number | null; regionGap: number }
  | { kind: 'search'; id: number; doc: number; hex?: string; text?: string; caseFold?: boolean; max: number }
  | { kind: 'strings'; id: number; doc: number; minLength: number }
  | { kind: 'release'; id: number; doc: number };

export type Response =
  | { kind: 'parsed'; id: number; ok: true; payload: ParsedPayload }
  | { kind: 'parsed'; id: number; ok: false; error: Diagnostic; raw: Uint8Array }
  | { kind: 'diffed'; id: number; payload: DiffPayload }
  | { kind: 'searched'; id: number; matches: Float64Array; patternLength: number; error?: string }
  | { kind: 'strings'; id: number; strings: FoundString[] }
  | { kind: 'released'; id: number }
  /** Unsolicited: the file's SHA-256, computed after the parse reply. */
  | { kind: 'hashed'; id: number; doc: number; sha256: string | null; raw: Uint8Array }
  | { kind: 'error'; id: number; message: string };
