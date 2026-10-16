# Hex Flex v2 — Architecture

Hex Flex v2 is a static web app: TypeScript, Svelte 5 for the shell, hand-written
imperative renderers for the hot paths, and a Web Worker for parsing and diffing.
The same framework-free core powers the browser app, the worker, the unit tests and
a Node CLI.

```
src/
  core/            pure TypeScript — no DOM, no framework
    image.ts       MemoryImage (extents + masks), ImageBuilder (overlap detection)
    ihex.ts        Intel HEX parser            srec.ts   Motorola S-record parser
    parse.ts       format detection            parse-common.ts  shared parser context
    write.ts       Intel HEX / S-record / binary writers
    analyze.ts     blocks, payload regions, byte statistics
    layout.ts      row layout for the grid (gap collapsing)
    diff.ts        byte diff → spans → regions; pad mode
    explain.ts     region explanations (shift detection, string/word/fill)
    checksum.ts    CRC presets (Rocksoft model) and sums
    search.ts      hex/text search, strings extraction
    inspect.ts     typed value inspector, Cortex-M vector table decoder
    format.ts      formatting, address-expression parser
    diagnostics.ts diagnostic and error types
  worker/          engine.worker.ts + protocol.ts — parse/diff/search off the main thread
  ui/              Svelte app
    grid/engine.ts the hex grid (custom scroll, recycled rows, selection)
    components/    screens, panels, minimap, ribbon, palette…
    state.svelte.ts application state (runes; documents are $state.raw)
  cli/main.ts      `hexflex` CLI (info / diff / dump / convert / crc)
tests/
  unit/            Vitest (+ fast-check property tests)
  e2e/             pytest + Playwright (Python, via uv)
  tools/           corpus generator, 3-oracle cross-validation
  perf/            benchmark vs legacy apps
legacy/            the previous React app and Blazor port, kept for reference
```

## Memory model

A `MemoryImage` is a sorted list of **extents**. An extent is a contiguous
allocation `[start, start + bytes.length)` whose first and last bytes are defined.
Holes of up to 256 bytes live *inside* an extent as cleared bytes of a `mask`;
larger holes separate extents. Fully defined extents (the normal case for firmware)
carry no mask at all.

Why: real firmware has a handful of large runs with occasional small holes, so the
extent count stays tiny and lookups are a binary search; but a pathological
"16 bytes on / 16 off" file stays bounded too (thousands of extents, not millions
of runs). The legacy apps used 64 KiB blocks with a per-byte dictionary (React) or
validity bitmap (Blazor).

Addresses are JS numbers (exact to 2^53). Core never applies 32-bit bitwise
operators to addresses — that is how the legacy React parser produced negative
addresses above `0x80000000`.

`ImageBuilder` appends sequential records into a growable buffer (no per-record
allocation). A write that starts below the highest address written so far is
checked against existing data, so overlaps are reported **with the line number of
the record that caused them**; later writes win.

## Parsing

Parsers work on raw bytes with a 256-entry hex lookup table — no string decoding.
Every problem becomes a `Diagnostic` with line, column and span, so the UI can
underline the offending field in the source line.

- **Strict mode** (default) throws on the first record error: bad character, odd
  digit count, length mismatch, checksum, typed-record length.
- **Lenient mode** collects record errors, skips malformed records, still applies
  data from records whose only problem is a checksum, and caps stored diagnostics.
- **Warnings** never block loading: missing EOF, content after EOF, overlaps,
  unknown record types, non-zero address fields, duplicate start records, 64 KiB
  segment / 4 GiB wrap, S5/S6 count mismatch.

Address semantics follow the Intel spec exactly:

| record | address of data byte *i* |
|---|---|
| after 04 (ELA) | `(ULBA << 16) + offset + i`, mod 2^32 |
| after 02 (ESA) | `(USBA << 4) + ((offset + i) mod 65536)` |

**micro:bit Universal Hex** (record types 0A Block Start with a board ID, 0B Block End,
0C Padded Data, 0D Custom Data, 0E Other Data): data records (00, and 0D inside a
block) apply only for the selected board (`universalBoard`, default the first);
0B/0C/0E are structure. The result lists the boards and their byte counts. Outside a
Universal Hex block, 0B–0E are unknown types as before.

A 02 replaces an earlier 04 base and vice versa. Python intelhex and GNU objcopy do
not implement the 02 wrap, and objcopy additionally *adds* 02 and 04 bases; SRecord
(`srec_cat`) agrees with the spec and with Hex Flex. See `TESTING.md`.

## Derived views

- **Runs**: maximal contiguous defined ranges (what intelhex calls segments).
- **Blocks**: runs merged across holes < 1 KiB — the navigation unit, identical in
  View and Compare.
- **Payload regions**: stretches of non-0xFF bytes merged across < 1 KiB — they keep
  a fully padded image readable when its blocks collapse into one.
- **Layout** (`layout.ts`): the address space in aligned rows (16 or 8 bytes). A row
  is shown if any image defines any byte in it; every stretch of one or more fully
  empty rows becomes one *gap row* that states the exact undefined range. Compare
  builds one layout from both images so rows line up.

## Diff

`diffImages` sweeps the elementary intervals of both images' extents. Within an
interval where both sides are fully defined it runs a tight equality loop; otherwise
it classifies per byte with `classify()`:

| A | B | strict | pad = P |
|---|---|---|---|
| defined | defined | same / modified | same / modified |
| defined | — | removed | same if A = P, else removed |
| — | defined | added | same if B = P, else added |

Output: homogeneous **spans** in typed arrays, merged into **regions** across ≤ N
unchanged bytes (default 16). The grid never needs per-byte diff arrays: it
classifies the ~40 visible rows on the fly from the images, so memory is O(spans).

`classify.ts` labels every region (edit / text / added / removed / moved / fix-up /
padding). Regions that are ≥ 90 % added or removed take that class.

Re-link detection is gated by architecture (`detectArch`): it runs only when either
image shows Cortex-M evidence (`findCortexM`: a vector table at a block start or at a
256-byte boundary in a block's first 64 KiB — SP in SRAM, Reset/NMI/HardFault Thumb
pointers into the image, at most one odd entry in the first 16 — or an i.MX RT IVT with
its self pointer). On the 52-file public corpus this is right for every file: all AVR,
PIC, 8051, RISC-V and MIPS images are generic, all Cortex-M ones (STM32, Kinetis,
nRF51/52, i.MX RT, CH32F103) are detected.

Fix-ups (Cortex-M only) are regions whose every change is a Thumb-2 BL/B.W re-link or a
32-bit value changed by a recurring delta (address-like values need 3 regions, other
immediates 5; each region votes once per delta, so one edited table cannot vouch for
itself; deltas must be even and ≥ 4). A region with a dominant shift is *moved* only if
it is at least 64 bytes (short regions of repetitive code match themselves at the code's
period) and its **residual** — bytes that still differ after aligning by the shift,
excluding calls and pointers re-linked by an accepted delta — is zero; otherwise it is an
edit that keeps its shift, so the grid can mute the aligned bytes and highlight the real
ones.

`explain.ts` turns a region into an explanation:
*moved content* (dominant constant shift found by voting 8-byte anchors, verified
by sampling — the classic "code inserted earlier, everything after it moved"),
*text changed*, *32-bit word changed*, or *fill only on one side*.

## Concatenated files

By default parsing stops at the first EOF (S7/S8/S9) record, as the specifications
require; if more *records* follow, the result reports `ignoredRecordLines` and a warning.
With `includeAfterEof` each further EOF starts a new image: the address base resets to
linear 0, start records of later images do not override the first one, and the result
counts `concatenated` images.

## Flash sector maps

`flash.ts` holds STM32 sector layouts transcribed from the reference manuals and two
analyses: `sectorUsage` (defined and programmed bytes per sector, bytes outside the map)
and `sectorChanges` (changed bytes per sector from the diff spans — every change means
the sector must be erased and reprogrammed). `suggestLayout` picks a preset from the
image's address range for the *Auto* setting.

## Worker

`engine.worker.ts` parses, diffs, searches and extracts strings. Each parsed image
is cached in the worker by document id, and a copy of the extents is transferred to
the main thread (which owns rendering). Diff/search/strings then run in the worker
without moving image data again.

The parse reply is sent before the file's SHA-256 is computed: `crypto.subtle.digest`
blocks the worker for roughly 5 ms per MB in Chrome, which would otherwise delay the
first paint (≈ 600 ms on a 120 MB file). The raw file bytes stay in the worker and are
transferred back together with the hash in a follow-up `hashed` message; the UI uses
them to show offending source lines and to re-parse (lenient mode, include after EOF).

The worker is started at idle time after the landing page renders, and warms its JIT
by parsing a small synthetic image, so the user's first file runs optimised code.

## The hex grid (`ui/grid/engine.ts`)

- **Custom scroll.** `scrollY` is a number of pixels over `totalRows × rowHeight`,
  driven by wheel, touch, keyboard and the minimap. No element is ever millions of
  pixels tall, so browser height limits (~33 M px in Chrome, ~17.9 M in Firefox)
  never apply — a 120 MB HEX file is ~2.5 M rows.
- **Ring-buffer row pool.** Row *r* always renders into slot `r mod N`. Scrolling
  by *k* rows rewrites only *k* rows; the rest just get a new `translateY`.
- **Own selection model.** `user-select: none`; the engine tracks cursor, anchor and
  head as addresses, renders selection per visible cell, and handles copy itself
  (with a 16 MiB clipboard cap — export is offered instead).
- Columns are configurable (`hex`/`ascii` per side), which gives View, side-by-side
  Compare (A | B, rows locked together) and the narrow single-side layout from one
  engine.
- Svelte never touches per-row or per-byte state; the engine reports cursor,
  selection, hover and scroll through callbacks.

## Minimap and ribbon

Both summarise address ranges into colours (`ui/profile.ts`), sampling at most
2,048 bytes per bucket so a redraw is bounded regardless of image size. The minimap
works in row space (it lines up with the grid and doubles as the scrollbar); the
ribbon works in address space (blocks to scale, big gaps compressed into breaks).
Colour modes: byte class (modulated by entropy) or entropy (viridis ramp), and diff
kinds in Compare.

## Offline and privacy

Nothing leaves the browser: files are read with `File.arrayBuffer()` and parsed in
the worker. A build-time plugin emits `sw.js` with a precache list of every build
asset and a cache name derived from that list, so a new deploy installs a new cache
and removes the old one. Fonts are self-hosted (Latin subsets only).
