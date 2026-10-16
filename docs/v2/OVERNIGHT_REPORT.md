# Hex Flex v2 — overnight report (2026-10-15 → 16)

Branch `branch/v2-revamp` (from `branch/blazor-migration` @ f9d1f2e). **Nothing pushed.**

## Decision: neither master nor Blazor — a TypeScript rewrite

"Fast" was the headline. The Blazor port had already moved every hot path into JS
(interop cost ~1 s per call) and ships ~7 MB; the React app builds a `Map` entry per
byte and pulls React + Tailwind's runtime compiler from CDNs. v2 is TypeScript + Svelte 5
for the shell, a framework-free core shared by the browser, a Web Worker, tests and a
CLI, and hand-written renderers for the grid/minimap/ribbon. Both old apps are kept in
`legacy/` for reference and benchmarking.

## What it does now

- **View**: virtualised grid (custom scroll, any size), byte-class colours, entropy/class
  minimap, address ribbon, blocks with CRC-32, payload regions, **flash sector map**
  (STM32 presets), Cortex-M vector tables, strings, hex/text search with wildcards,
  inspector (u8…f64 LE/BE), 17 checksums incl. **STM32 hardware CRC**, copy-as (hex,
  C array, Python, Base64…), export .bin/.hex/.srec, command palette, deep links,
  shortcuts, light/dark, phone layout, offline.
- **Compare**: side-by-side A | B, change regions **classified** — edit / text / added /
  removed / moved (shift detection, several zones) / re-link fix-up (Thumb-2 BL/B.W and
  pointers with recurring deltas) / padding — opening on the real changes;
  real consecutive builds: **309 regions → 7 edits + 1 removal**. Metadata diff (start
  address, EOF, records…), flash sectors to reprogram, missing = 0xFF mode,
  Markdown report + CSV.
- **Parsing**: Intel HEX 00–05 with spec-exact 02/04 addressing and S19/S28/S37;
  line/column errors with the bad field highlighted; lenient mode; concatenated files
  ("Include them"); overlap/wrap/EOF warnings.
- **CLI** `hexflex info|diff|dump|convert|crc` (same core).

## Evidence

| | |
|---|---|
| Unit + property tests (Vitest, fast-check) | 179 |
| End-to-end tests (pytest + Playwright, Chromium; Firefox 67 + 1 skip) | 70 |
| Cross-validation vs intelhex, SRecord, objcopy | 176 files, 0 unexplained mismatches |
| Accessibility | axe: no serious/critical issues on landing, View, Compare |
| Clean clone | `npm ci && npm run check && npm test && npm run build` ✓ |

Performance (see `PERFORMANCE.md`): cold start 202 ms (React 357, Blazor 623); open a
1.8 MB package 140 ms (195 / 243); compare 233 ms (357 / 360); 117 MB image **0.84 s,
133 MB heap** (React 3.6 s, 954 MB; Blazor can't). At 4× CPU throttle: open 518 ms
(719 / 1489), compare 798 ms (1927 / 2067).

## Review loop

A second model (Fable) reviewed the plan, the running UI (screenshots, twice) and the
core code (adversarial). Adopted: extent+mask image model, metadata diff, payload
regions, pad truth table, second oracle for 02-wrap, custom scroll, classification and
noise filtering, sector map, and fixes for six real bugs it found (quadratic overlap
check, branch decode above 0x80000000, keyboard edge cases, overlap counts, line counts).

## Findings worth knowing

- **Legacy bugs**: React computes ELA with `<< 24` (negative addresses ≥ 0x80000000),
  ignores 02 records, accepts unknown types/overlaps silently. Blazor caps files at 10 MB.
- **GNU objcopy adds 02 and 04 bases** instead of replacing (non-standard); intelhex
  and objcopy don't implement the 02 64 KiB wrap; srec_info rejects CR-only files.
- **STM32Cube "FULL" demo hex files are several HEX files concatenated** — every
  standard tool stops at the first EOF and drops ~80 % of the firmware. Hex Flex says so
  and offers to include the rest.
- A pair of builds whose images differ by **one byte and a missing start
  record** — now a visible warning chip in Compare.

## Decisions for you

1. **Merge / deploy**: merging into `master` deploys v2 to GitHub Pages (workflow
   updated). Push the branch first for review?
2. **Delete `legacy/`** once you're happy (kept for comparison).
3. **Concatenated files**: currently opt-in (toast). Make "include after EOF" automatic?
4. **Fix-up thresholds** are conservative (ambiguous changes stay "edits"); tune if you
   see noise in your builds.
5. Flash preset auto-detection assumes STM32F76x single bank for 2 MB images at
   0x08000000 — set your device's preset if different (remembered per browser).

## How to look

```bash
git checkout branch/v2-revamp
npm ci && uv sync
npm run dev                     # then try "diff two demo builds" or drop two of your own builds
npm run build && uv run pytest  # E2E
```

## Follow-up: beyond STM32 (2026-10-16)

The first pass was tested almost only on STM32 builds. Follow-up work tested Hex Flex as
a general Intel HEX tool. Details are in `TESTING.md` under "Beyond STM32".

- **52 public HEX files** from GitHub (AVR, Cortex-M incl. nRF52/i.MX RT, RISC-V, PIC32,
  PIC16/18, 8051, micro:bit) now go through the cross-validator (228 files in total,
  0 unexplained mismatches) and through unit tests.
- **Ground-truth pairs**: real arm-none-eabi-gcc builds and synthetic 8051 / AVR / PIC18
  / PowerPC / RISC-V / x86 pairs with known changes. Every intentional change is shown.
- **Compare heuristics are now architecture-gated.** Thumb re-link detection made
  coincidental "fix-ups" out of AVR code. It now runs only when Cortex-M is detected
  (vector table, also behind an MBR, or the i.MX RT boot header). Three more rules make
  hiding a change harder: "moved" needs ≥ 64 bytes and zero unexplained bytes, and one
  edited table can no longer vouch for its own delta.
  Effect on the STM32 pair: 309 regions → **8 edits + 1 removal** (was 7 + 1).
- **micro:bit Universal Hex** (record types 0A–0E): previously ~4,400 unknown-type
  warnings and both images merged into one. Now each board's image can be selected in
  View, Compare and the CLI (`--board`). Validated against the micro:bit Foundation's
  own library.
