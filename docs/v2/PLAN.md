# Hex Flex v2 — Revamp Plan

Branch: `branch/v2-revamp` (cut from `branch/blazor-migration` @ f9d1f2e).
Status: **implemented** — see *Status and decisions* at the end. This document keeps the
original audit and requirement IDs (referenced by tests).

## 1. Why a revamp

Hex Flex today exists twice — the React app on `master` (deployed) and a nearly
finished Blazor WASM port. Both work for the happy path, but neither is what the tool
*should* be. Audit findings that drive this plan:

| # | Finding | Where |
|---|---|---|
| A1 | Extended Linear Address computed with `<< 24` on a JS int32 → **negative addresses for anything ≥ 0x80000000** | React `hexParser.ts` |
| A2 | Record type 0x02 (segment address) ignored → wrong addresses | React |
| A3 | Unknown record types, wrong field lengths, non-zero address on 02/04, extra trailing chars → all silently accepted | React + Blazor |
| A4 | Overlapping data records silently overwrite — no warning | React + Blazor |
| A5 | Missing EOF / data after EOF — silent | React + Blazor |
| A6 | Errors report byte offsets (Blazor) or dump the whole line (React) — never "line 1234, column 9: checksum is 0x3A, expected 0x3B" | both |
| A7 | Validator only looks at first 5 lines | both |
| A8 | "Segments" in single view exclude 0xFF bytes, but Compare segments are row-based and include them → the same file shows different segments in the two modes | both |
| A9 | Compare navigation steps **byte by byte** — a 4 KB change takes 4096 clicks; region jump was bolted on later | both |
| A10 | Compare shows a single merged grid; for a modified byte you see only one value | both |
| A11 | Performance: React builds a `Map` entry per byte (~800k entries) and loads React from esm.sh + Tailwind's runtime compiler from a CDN; Blazor ships a multi-MB runtime and needed all rendering moved to JS anyway | both |
| A12 | No keyboard navigation, no selection model, no copy, no search, no data inspector, no hashes — table stakes for a firmware tool | both |
| A13 | 10 MB upload cap (Blazor) | Blazor |
| A14 | Uploading a new file throws away the view position; no way to swap A/B; no deep links | both |

## 2. Technology decision

**TypeScript + Vite + Svelte 5, with hand-written imperative renderers for the hot
paths (hex grid, minimap, overview), and all parsing/diffing in a Web Worker.**

Why not Blazor: the core logic is ~600 lines of pure code; the Blazor port already had
to move every hot path into JS (`memory/project_phase4_perf_investigation.md`) because
each interop call cost ~1 s. What remains in C# is the part JS does equally well, and
the price is a multi-MB runtime download and slow cold start. "Fast" is the headline
requirement, so the runtime goes.

Why not React: the hot paths are imperative either way; React adds weight and
reconciliation cost for no benefit. Svelte compiles away, keeps the shell UI declarative,
and its runtime is a few KB.

Core logic is **framework-free TypeScript** (`src/core/`) so it runs unchanged in the
browser, the worker, Vitest, and a Node CLI.

The CLI (`hexflex info|diff|dump`) is the cross-validation harness: it lets Python
`intelhex` (ground truth) be compared against our core over the entire real corpus in
seconds.

Legacy code moves to `legacy/react` and `legacy/blazor` for reference and side-by-side
perf comparison; it can be deleted once v2 is accepted.

## 3. Architecture

```
src/
  core/                 pure TS, no DOM
    hex/parse.ts        streaming Intel HEX parser → MemoryImage + diagnostics
    hex/write.ts        MemoryImage → Intel HEX (used by tests + export)
    image.ts            MemoryImage: sorted contiguous runs (start, Uint8Array)
    layout.ts           virtual row model: data rows + collapsed gap rows
    diff.ts             interval sweep diff → regions + stats
    search.ts           byte pattern / text search over runs
    inspect.ts          typed reads (u8..u64, i*, f32/f64, LE/BE)
    hash.ts             CRC-32 (+ SHA-256 via SubtleCrypto in UI)
    format.ts           hex/size formatting, address-expression parsing
  worker/               parse/diff off the main thread, transferable buffers
  ui/                   Svelte shell + imperative renderers
    grid/               recycled-row hex grid (DOM, no innerHTML rebuild)
    minimap/            canvas overview with entropy/class coloring
  cli/                  node CLI over core
tests/
  unit/                 vitest (+ fast-check properties)
  e2e/                  pytest + playwright (python via uv)
  tools/                corpus generators, intelhex ground truth, perf harness
```

### Memory model
A `MemoryImage` is an ordered array of non-overlapping `Run { start: number; bytes: Uint8Array }`.
Real firmware is a handful of large contiguous runs, so this is far denser and faster than
the 64 KB-block + bitmap scheme: lookup is a binary search over a few runs; diff is a
linear interval sweep with `Uint8Array` compares; nothing allocates per byte.
Addresses are JS numbers (safe to 2^53) — no int32 bit tricks anywhere.

Parsing builds runs by appending contiguous records into growable buffers, so the
common case (sequential records) never copies more than amortized O(n).
Overlaps are detected and recorded as diagnostics; last write wins.

### Rendering
- Grid: fixed pool of row elements (viewport rows + small buffer), positioned with
  `transform`, contents updated by `textContent`/class swaps only. Target ≤ 2 ms per
  scroll frame. Native scrolling (not a fake scrollbar) so trackpads/wheel feel right;
  for very tall images the scroll height is scaled to stay under browser limits.
- Minimap + overview: canvas, computed once per image (per-pixel byte-class or entropy
  summary), redraw of the viewport indicator only on scroll.

## 4. Requirements

IDs are referenced by tests (`tests/TRACEABILITY.md` maps requirement → tests).

### Parsing (R-PARSE)
- **R-PARSE-01** Accept record types 00–05 per the Intel HEX spec (I8HEX/I16HEX/I32HEX).
- **R-PARSE-02** Address computation:
  - after 04: `(ULBA << 16) + offset + i`, modulo 2^32;
  - after 02: `(USBA << 4) + ((offset + i) mod 65536)` — segment wrap per spec. (intelhex does
    not wrap; documented deviation, covered by its own unit test.)
- **R-PARSE-03** Accept LF, CRLF and CR line endings, a UTF-8 BOM, blank lines, and
  trailing whitespace; upper or lower case hex.
- **R-PARSE-04** Fatal errors (file rejected, message names line + column + expected vs
  actual): non-hex character, odd digit count, byte count ≠ payload length, checksum
  mismatch, record shorter than header, non-`:` line that is not blank.
- **R-PARSE-05** Record-level validation as **errors**: type 01 with data, type 02/04 with
  length ≠ 2, type 03/05 with length ≠ 4; **warnings**: non-zero address field on 01/02/04/03/05.
- **R-PARSE-06** **Warnings** (file loads, diagnostics panel lists them): missing EOF,
  content after EOF (ignored), overlapping data (with address range and whether values
  differed), unknown record type (skipped), duplicate start-address record.
- **R-PARSE-07** Capture start address (CS:IP from 03, EIP from 05) and show it.
- **R-PARSE-08** Optional "lenient" mode: checksum errors become warnings so a damaged
  file can still be inspected (bad records highlighted).
- **R-PARSE-09** Parse 2 MB in < 40 ms and 100 MB in < 3 s on a dev laptop, off the UI thread.
- **R-PARSE-10** Byte-for-byte agreement with Python `intelhex` on every file in the corpus
  where intelhex accepts the file.

### Image model & statistics (R-IMG)
- **R-IMG-01** Runs: maximal contiguous ranges of defined bytes.
- **R-IMG-02** Blocks (UI "segments"): runs merged when the hole between them is < 1 KiB
  (threshold configurable). Holes inside a block are shown as undefined bytes, not hidden.
  The same definition is used in View and Compare.
- **R-IMG-03** Stats: lowest/highest address, defined byte count, span, fill ratio, run
  count, block count, record count, 0xFF/0x00 counts, start address.
- **R-IMG-04** Hashes: CRC-32 and SHA-256 of the raw file, and CRC-32 of the data image
  (bytes in address order, per block and total) — for release verification.

### View (R-VIEW)
- **R-VIEW-01** Virtualised grid: address | 16 hex bytes | ASCII; undefined bytes rendered
  distinctly; holes < 1 MiB rendered as rows of undefined bytes, larger holes collapsed into
  a single "gap" row that states its size and range.
- **R-VIEW-02** Byte-class colouring (0x00, 0xFF, printable ASCII, other) toggleable.
- **R-VIEW-03** Go to address: accepts `0x8004000`, `8004000h`, `08004000`, decimal with `#`
  prefix, and `+`/`-` relative offsets; addresses in holes land on the nearest data;
  addresses out of range give an inline message.
- **R-VIEW-04** Selection: click, shift+click, drag, keyboard (arrows, PgUp/PgDn,
  Home/End, Ctrl+Home/End). Status bar shows cursor address, selection range/length.
- **R-VIEW-05** Copy selection as hex string, hex with spaces, C array, base64, raw ASCII.
- **R-VIEW-06** Data inspector at cursor: u8/i8, u16/i16, u32/i32, u64/i64, f32, f64, LE and BE.
- **R-VIEW-07** Search: hex byte pattern (with `??` wildcards) and ASCII/UTF-8 text;
  next/prev, match count, highlight.
- **R-VIEW-08** Block list with ranges, sizes, CRC; click to jump; active block follows scroll.
- **R-VIEW-09** Minimap: whole image, colour by byte class or entropy; click/drag to navigate;
  viewport indicator.
- **R-VIEW-10** Address-space overview: a bar showing the full address range with blocks to
  scale (log-compressed gaps) — orientation for sparse images.
- **R-VIEW-11** 60 fps scrolling; no frame > 16 ms during continuous scroll on the corpus files.

### Compare (R-CMP)
- **R-CMP-01** Diff classes per address: unchanged, modified, added (only in B),
  removed (only in A).
- **R-CMP-02** Stats: counts per class, plus number of change regions.
- **R-CMP-03** Change regions: maximal runs of non-unchanged addresses, merged across
  ≤ 16 unchanged bytes (configurable); navigation steps **region by region**
  (n / shift+n), with a region list panel.
- **R-CMP-04** Side-by-side synchronised grids (A | B) on wide screens; unified grid with
  A→B tooltip on narrow screens.
- **R-CMP-05** "Treat undefined as 0xFF" option (erased flash) — padded vs unpadded builds
  compare equal.
- **R-CMP-06** Swap A/B; replace either file without losing the other.
- **R-CMP-07** Diff overview strip (address-space scale) and minimap coloured by diff class.
- **R-CMP-08** Export diff summary (regions list) as text/CSV.
- **R-CMP-09** Diff of two 2 MB images in < 30 ms.

### Loading & shell (R-APP)
- **R-APP-01** Drag-and-drop anywhere in the window, file picker, and paste of HEX text.
  Dropping two files in Compare fills A and B.
- **R-APP-02** No size cap other than memory; progress shown for files > 5 MB.
- **R-APP-03** Errors show file name, line, column, and the offending line with the bad
  field highlighted.
- **R-APP-04** Everything runs locally; zero network requests after initial load; works
  offline (service worker). Fonts self-hosted.
- **R-APP-05** Cold load: < 100 KB JS+CSS gzipped; first paint < 300 ms on localhost.
- **R-APP-06** Keyboard-accessible; visible focus; ARIA labels; respects
  `prefers-reduced-motion`; dark and light themes.
- **R-APP-07** Builds as static files for GitHub Pages under a sub-path; footer shows
  build number + commit.
- **R-APP-08** URL hash keeps mode and cursor address so reload/back keeps place.

### CLI (R-CLI)
- **R-CLI-01** `hexflex info <file> [--json]` → stats, runs, blocks, diagnostics, hashes.
- **R-CLI-02** `hexflex diff <a> <b> [--json]` → stats + regions.
- **R-CLI-03** `hexflex dump <file> [--range a:b]` → hexdump text.

## 5. Test strategy

1. **Unit (Vitest)** — every R-PARSE/R-IMG/R-CMP rule has at least one positive and one
   negative test; table-driven tests for each error class with line/column assertions.
2. **Property tests (fast-check)** — random images → write HEX with random record sizes,
   02/04 addressing mixes, line endings, case → parse → identical image. Random A/B →
   diff stats equal a naive per-address reference implementation.
3. **Ground truth (Python intelhex)** — `tests/tools/ground_truth.py` dumps runs + SHA-256
   per run for every corpus file; `cross_validate.py` runs the CLI on the same files and
   diffs. Diff stats for consecutive firmware versions checked against a naive Python diff.
4. **Synthetic corpus** — `tests/tools/gen_corpus.py` writes edge-case files (each record
   type, segment wrap, 4 GiB top, overlaps, bad checksums, odd lengths, CR-only, BOM,
   lowercase, huge sparse spans, 100 MB stress file, empty, EOF-only, no EOF, data after EOF).
5. **E2E (pytest + Playwright, Python via uv)** — load, navigate, goto, selection, copy,
   search, inspector, compare navigation, errors, drag-drop, keyboard-only flows, themes,
   mobile width. Screenshots in `test_output/` are reviewed.
6. **Performance (Playwright + CDP)** — measure load→first-grid time, scroll frame times
   (p50/p95/max) over a scripted scroll, goto latency, compare time; budgets enforced.
7. **Legacy comparison** — same perf harness pointed at React master and Blazor build to
   quantify improvement.

## 6. Milestones (each ends with tests green + commit)

1. Scaffold: move legacy, Vite/Svelte/Vitest, pyproject updates, CI.
2. Core: parser, image, layout, diff, search, inspect, hash, format + unit/property tests.
3. Ground truth + synthetic corpus + CLI cross-validation over the full real corpus.
4. View UI: grid, minimap, overview, blocks, goto, selection, inspector, search.
5. Compare UI: side-by-side, regions, overview, options.
6. Polish: design pass, themes, a11y, offline, deep links, error UX.
7. E2E + perf suites, legacy comparison, docs.


---

## Status and decisions (end of the first build night)

### Review loop
The plan was critiqued twice by a second model (Fable) — once as a plan, once from
screenshots of the running app — and the core/grid code was given an adversarial
correctness review. Decisions taken from the reviews:

| Review point | Decision |
|---|---|
| Run model explodes on "16 on / 16 off" files | Extents + definedness mask (holes ≤ 256 B inside an extent) |
| Byte diff misses the corpus's real difference (missing type-05 record) | Metadata diff (start address, EOF, records, problems, hashes) with a warning chip |
| Definedness blocks hide content in padded images | Blocks **and** payload regions (non-0xFF) |
| Pad mode semantics | Truth table in `ARCHITECTURE.md`; real content on one side stays added/removed |
| 02-wrap "documented deviation" needs a second oracle | srec_cat agrees with the spec; objcopy found to *add* 02 and 04 bases |
| 1 MiB hole threshold renders 65k empty rows | Any fully empty row collapses into a gap row with the exact range |
| Goto into a hole silently moves | Lands on the gap row and explains |
| Scroll-height limits for 120 MB files | Custom scroll model; no tall elements |
| Worker ownership | Worker caches images per document; main thread owns rendering copies |
| Compare region list is a wall of identical cards; amber everywhere | Region **classification** (moved / fix-up / text / padding / added / removed / edit), filters, muted colours for noise |
| Region semantics | Lens explains moved content, re-linked Thumb-2 branches, strings, words, fill |
| Signature touch | Entropy minimap/ribbon (also the landing hero) |

### Requirement status
All R-PARSE, R-IMG, R-VIEW, R-CMP and R-CLI requirements are implemented and covered by
tests, with these notes:

- **R-IMG-04** CRC-32 of the image and per block, SHA-256 of the file; plus 12 CRC presets
  and 5 sums for any selection.
- **R-VIEW-01** gap threshold is "one fully empty row" (see review above).
- **R-CMP-03** default region gap 16 B (0/4/16/64/256 selectable).
- **R-CMP-04** side-by-side ≥ 1180 px of grid width, hex-only A | B ≥ 900 px, B-only below.
- **R-APP-05** first contentful paint ≈ 110 ms on localhost; 66 KB JS + 9 KB CSS gzipped
  (+ 88 KB of self-hosted fonts, precached for offline).
- **R-APP-08** deep links keep cursor and selection.
- Added beyond the plan: flash sector maps (STM32 presets) with sectors-to-reprogram in
  Compare and the CLI, S-record support, Node CLI, strings panel, vector-table decode,
  shift detection, region classification with Thumb-2 branch decoding, command palette,
  demo images, offline service worker, phone layouts (8 bytes/row, drawers).

### Deferred / ideas
- "Align B by −shift from X" re-diff for moved content.
- Recent files (IndexedDB), compare with an address offset, string-level diff panel.
- Visual-regression (pixel) tests; Firefox/WebKit E2E runs.
