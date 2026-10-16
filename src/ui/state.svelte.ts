/**
 * Application state. Documents and diff results are `$state.raw` — never deep
 * proxies — because they hold large typed arrays.
 */
import { closeDoc, isDoc, loadBytes, loadFile, type Doc, type LoadFailure, type LoadOptions } from './doc';
import { diffInWorker, onHashed } from './engine';
import type { DiffPayload } from '../worker/protocol';
import { SpanList } from '../core/diff';
import { buildLayout, type Layout } from '../core/layout';
import type { ColorMode } from './profile';
import { hex } from '../core/format';
import { universalBoardName } from '../core/universal';

export type Mode = 'view' | 'compare';
export type Slot = 'view' | 'a' | 'b';
export type Theme = 'system' | 'dark' | 'light';

export interface Toast {
  id: number;
  kind: 'info' | 'ok' | 'warn' | 'err';
  text: string;
  action?: { label: string; run: () => void };
}

export interface CompareResult {
  payload: DiffPayload;
  spans: SpanList;
  layout: Layout;
}

function readPref<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const v = localStorage.getItem(key) as T | null;
    return v && allowed.includes(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

function writePref(key: string, v: string): void {
  try {
    localStorage.setItem(key, v);
  } catch {
    /* private mode */
  }
}

class AppState {
  mode = $state<Mode>('view');

  view = $state.raw<Doc | null>(null);
  viewFail = $state.raw<LoadFailure | null>(null);
  a = $state.raw<Doc | null>(null);
  b = $state.raw<Doc | null>(null);
  failA = $state.raw<LoadFailure | null>(null);
  failB = $state.raw<LoadFailure | null>(null);
  loading = $state<Record<Slot, string | null>>({ view: null, a: null, b: null });

  /** File SHA-256 per document id (arrives shortly after parsing). */
  hashes = $state<Record<number, string>>({});
  /** Raw file bytes per document id (arrive with the hash; used to show source lines). */
  raws = $state.raw<Record<number, Uint8Array>>({});
  compare = $state.raw<CompareResult | null>(null);
  comparing = $state(false);
  pad = $state<number | null>(null);
  regionGap = $state(16);

  theme = $state<Theme>(readPref('hexflex.theme', ['system', 'dark', 'light'] as const, 'system'));
  byteClasses = $state(readPref('hexflex.byteClasses', ['on', 'off'] as const, 'on') === 'on');
  colorMode = $state<ColorMode>(readPref('hexflex.colorMode', ['class', 'entropy'] as const, 'class'));
  /** Flash sector map: 'auto' (suggest from the image), 'none', or a preset id. */
  flashLayout = $state<string>(readPref('hexflex.flash', ['auto', 'none', 'stm32f76x-2m-single', 'stm32f76x-2m-dual', 'stm32f74x-1m', 'stm32f4-1m', 'stm32f42x-2m', 'stm32h74x-2m', 'stm32l4-1m'] as const, 'auto'));
  paletteOpen = $state(false);
  helpOpen = $state(false);
  toasts = $state<Toast[]>([]);

  setTheme(t: Theme): void {
    this.theme = t;
    writePref('hexflex.theme', t);
    if (t === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = t;
  }

  toggleTheme(): void {
    const dark = this.theme === 'dark' || (this.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    this.setTheme(dark ? 'light' : 'dark');
  }

  setByteClasses(on: boolean): void {
    this.byteClasses = on;
    writePref('hexflex.byteClasses', on ? 'on' : 'off');
  }

  setFlashLayout(id: string): void {
    this.flashLayout = id;
    writePref('hexflex.flash', id);
  }

  setColorMode(m: ColorMode): void {
    this.colorMode = m;
    writePref('hexflex.colorMode', m);
  }

  toast(kind: Toast['kind'], text: string, action?: Toast['action'], ms = 4500): number {
    const id = Math.random();
    this.toasts = [...this.toasts, { id, kind, text, action }];
    setTimeout(() => this.dismiss(id), ms);
    return id;
  }

  dismiss(id: number): void {
    this.toasts = this.toasts.filter((t) => t.id !== id);
  }

  /** Route dropped/picked files: two files → compare; one → current mode's free slot. */
  async openFiles(files: File[], target?: Slot): Promise<void> {
    if (!files.length) return;
    if (files.length >= 2 && !target) {
      const [fa, fb] = [...files].sort((x, y) => x.lastModified - y.lastModified || x.name.localeCompare(y.name));
      this.mode = 'compare';
      await Promise.all([this.load('a', fa), this.load('b', fb)]);
      if (files.length > 2) this.toast('info', `Compared the two oldest of ${files.length} files.`);
      return;
    }
    const slot: Slot = target ?? (this.mode === 'view' ? 'view' : !this.a ? 'a' : !this.b ? 'b' : 'b');
    await this.load(slot, files[0]);
  }

  async load(slot: Slot, file: File | { name: string; bytes: Uint8Array }, opts: LoadOptions = {}): Promise<void> {
    performance.mark('hf:load-start');
    this.loading = { ...this.loading, [slot]: file.name };
    try {
      const r = file instanceof File ? await loadFile(file, opts) : await loadBytes(file.name, file.bytes, Date.now(), opts);
      performance.mark('hf:parsed');
      this.applyResult(slot, r);
    } catch (e) {
      this.toast('err', `Could not open ${file.name}: ${e instanceof Error ? e.message : e}`);
    } finally {
      this.loading = { ...this.loading, [slot]: null };
    }
  }

  async retryLenient(slot: Slot): Promise<void> {
    const f = slot === 'view' ? this.viewFail : slot === 'a' ? this.failA : this.failB;
    if (!f) return;
    this.loading = { ...this.loading, [slot]: f.name };
    try {
      this.applyResult(slot, await f.retry());
    } finally {
      this.loading = { ...this.loading, [slot]: null };
    }
  }

  private applyResult(slot: Slot, r: Doc | LoadFailure): void {
    if (slot === 'view') {
      if (isDoc(r)) {
        this.forget(this.view);
        this.view = r;
        this.viewFail = null;
      } else this.viewFail = r;
    } else if (slot === 'a') {
      if (isDoc(r)) {
        this.forget(this.a);
        this.a = r;
        this.failA = null;
      } else this.failA = r;
    } else {
      if (isDoc(r)) {
        this.forget(this.b);
        this.b = r;
        this.failB = null;
      } else this.failB = r;
    }
    if (isDoc(r) && r.errorCount) this.toast('warn', `${r.name}: opened leniently with ${r.errorCount} error(s). See Problems.`);
    if (isDoc(r) && r.ignoredRecordLines > 0) {
      this.toast(
        'warn',
        `${r.name} continues after its end-of-file record — ${r.ignoredRecordLines.toLocaleString('en-US')} more lines of records were ignored (likely several HEX files joined). Including them re-reads the file; where images overlap, later bytes win.`,
        { label: 'Include them', run: () => void this.includeAfterEof(slot) },
        12000,
      );
    }
    // Universal Hex: say so once, on open (not again when the user picks another board).
    if (isDoc(r) && r.universal && r.universal.boards.length > 1 && !this.choosingBoard) {
      const { boards, board } = r.universal;
      const other = boards.find((b) => b.id !== board)!;
      this.boardToast[slot] = this.toast(
        'info',
        `${r.name} is a micro:bit Universal Hex with ${boards.length} images. Showing board 0x${hex(board, 4)} (${universalBoardName(board)}).`,
        { label: `Show 0x${hex(other.id, 4)}`, run: () => void this.selectBoard(slot, other.id) },
        8000,
      );
    }
    if (slot !== 'view') void this.recompare();
  }

  /**
   * Release a document that is being replaced or closed: its worker image, raw bytes and
   * hash. (A document only ever occupies one slot — mode switches move it, swap exchanges.)
   */
  private forget(doc: Doc | null): void {
    if (!doc) return;
    closeDoc(doc);
    if (doc.id in this.raws) {
      const { [doc.id]: _r, ...raws } = this.raws;
      this.raws = raws;
    }
    if (doc.id in this.hashes) {
      const { [doc.id]: _h, ...hashes } = this.hashes;
      this.hashes = hashes;
    }
  }

  /** Re-open a document reading past its EOF record (concatenated HEX files). */
  async includeAfterEof(slot: Slot): Promise<void> {
    if (!(await this.reopen(slot, { includeAfterEof: true }))) return;
    const now = slot === 'view' ? this.view : slot === 'a' ? this.a : this.b;
    if (now && now.concatenated) this.toast('ok', `Loaded ${now.concatenated + 1} concatenated images from ${now.name}.`);
  }

  /** Show another board's image from a micro:bit Universal Hex. */
  async selectBoard(slot: Slot, board: number): Promise<void> {
    const t = this.boardToast[slot];
    if (t !== undefined) this.dismiss(t);
    this.choosingBoard = true;
    try {
      await this.reopen(slot, { universalBoard: board });
    } finally {
      this.choosingBoard = false;
    }
  }
  private choosingBoard = false;
  private boardToast: Partial<Record<Slot, number>> = {};

  /** Re-read the open document of a slot with changed parse options. */
  private async reopen(slot: Slot, change: LoadOptions): Promise<boolean> {
    const doc = slot === 'view' ? this.view : slot === 'a' ? this.a : this.b;
    if (!doc) return false;
    // The raw bytes come back from the worker with the file hash; wait for them if needed.
    let raw = this.raws[doc.id];
    if (!raw) {
      this.loading = { ...this.loading, [slot]: doc.name };
      raw = await new Promise<Uint8Array>((resolve) => {
        const off = onHashed((id, _sha, bytes) => {
          if (id === doc.id) {
            off();
            resolve(bytes);
          }
        });
      });
    }
    const opts: LoadOptions = { lenient: doc.lenient, includeAfterEof: doc.includeAfterEof, universalBoard: doc.universal?.board, ...change };
    await this.load(slot, { name: doc.name, bytes: raw.slice() }, opts);
    return true;
  }

  async recompare(): Promise<void> {
    const a = this.a;
    const b = this.b;
    if (!a || !b) {
      this.compare = null;
      return;
    }
    this.comparing = true;
    try {
      const payload = await diffInWorker(a.id, b.id, this.pad, this.regionGap);
      if (a !== this.a || b !== this.b) return; // superseded
      const spans = new SpanList(0);
      spans.starts = payload.starts;
      spans.ends = payload.ends;
      spans.kinds = payload.kinds;
      spans.length = payload.kinds.length;
      this.compare = { payload, spans, layout: buildLayout([a.image, b.image]) };
    } catch (e) {
      this.toast('err', `Compare failed: ${e instanceof Error ? e.message : e}`);
    } finally {
      this.comparing = false;
    }
  }

  setPad(p: number | null): void {
    this.pad = p;
    void this.recompare();
  }

  setRegionGap(g: number): void {
    this.regionGap = g;
    void this.recompare();
  }

  swap(): void {
    [this.a, this.b] = [this.b, this.a];
    [this.failA, this.failB] = [this.failB, this.failA];
    void this.recompare();
  }

  clear(slot: Slot): void {
    if (slot === 'view') {
      this.forget(this.view);
      this.view = null;
      this.viewFail = null;
    } else if (slot === 'a') {
      this.forget(this.a);
      this.a = null;
      this.failA = null;
      this.compare = null;
    } else {
      this.forget(this.b);
      this.b = null;
      this.failB = null;
      this.compare = null;
    }
  }

  /** Move the viewed file into compare slot A (or the reverse) for a smooth hand-off. */
  switchMode(m: Mode): void {
    if (m === this.mode) return;
    if (m === 'compare' && this.view && !this.a && !this.b) {
      this.a = this.view;
      this.view = null;
    } else if (m === 'view' && !this.view && (this.a || this.b) && !(this.a && this.b)) {
      this.view = this.a ?? this.b;
      this.a = null;
      this.b = null;
      this.compare = null;
    }
    this.mode = m;
  }
}

export const app = new AppState();
onHashed((doc, sha, raw) => {
  if (sha) app.hashes = { ...app.hashes, [doc]: sha };
  app.raws = { ...app.raws, [doc]: raw };
});
