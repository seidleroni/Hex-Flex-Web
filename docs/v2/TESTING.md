# Hex Flex v2 — Testing

Principle (carried over from the migration rules): **never validate against our own
code.** Expected values come from independent tools — Python `intelhex`, SRecord
(`srec_info`/`srec_cat`), GNU `objcopy` — or from an independent generator/naive
reference written for the test.

## Layers

| Layer | Tool | What it proves | Command |
|---|---|---|---|
| Unit + property | Vitest, fast-check | core rules, invariants, round trips, fuzz | `npm test` |
| Synthetic corpus | Python generator + Vitest | 42 edge-case files behave as the generator predicts | `uv run python tests/tools/gen_corpus.py && npm test` |
| Public corpus | GitHub files + Vitest | 52 files from 8 families open cleanly; architecture detection right for every one | `uv run python tests/tools/fetch_external.py && npm test` |
| Ground-truth pairs | gcc builds + Python generator + Vitest | every intentional change between two builds is shown, never hidden as moved/fix-up | `uv run python tests/tools/gen_pairs.py && uv run python tests/tools/build_arm_pairs.py && npm test` |
| Universal Hex | micro:bit Foundation library + Vitest | each board's image extracted exactly | `npm test` |
| Cross-validation | Python, 3 oracles | byte-identical images on the real and public corpus | `npm run build:cli && uv run python tests/tools/cross_validate.py` |
| End-to-end | pytest + Playwright (Python) | the built app, against intelhex ground truth | `npm run build && uv run pytest` |
| Performance | Playwright | load/scroll/compare vs legacy apps | `uv run python tests/perf/bench.py --big` |

All artifacts go to `test_output/` (gitignored).

## Unit and property tests (`tests/unit`)

- **Parsers**: every record type, both address modes, wraps at 64 KiB (segment) and
  4 GiB (linear), start records, line endings (LF/CRLF/CR/mixed), BOM, whitespace,
  lowercase, Ctrl-Z; every error class with exact line/column; lenient mode;
  diagnostic capping; overlap folding (a file concatenated twice → one warning).
- **Round trips**: random sparse images (clusters near 0, 0x0800_0000, 0x8000_0000,
  top of 4 GiB) → writer (random record size 1–255, random EOL and case, linear or
  segment addressing; S19/S28/S37) → parser → identical image.
- **Mutation fuzz**: change one hex digit anywhere in a valid file → the parser
  always reports an error on exactly that line.
- **Garbage fuzz**: random bytes and record-shaped junk never hang and never throw
  anything but `ParseError`.
- **Image model**: builder vs a `Map` model under random overlapping writes;
  structural invariants (extent gaps, mask ends, maximal runs).
- **Diff**: counts and spans vs a naive per-address reference in strict and pad
  modes; symmetry (`diff(B,A)` swaps added/removed); self-diff; region totals.
- **Layout**: every defined byte maps to exactly one row; rows monotonic; no
  adjacent gaps; gaps never at the ends (8/16/32 bytes per row).
- **Checksums**: every CRC preset's catalogue check value; CRC-32 vs `node:zlib`
  incrementally; STM32 word-wise CRC vs a known hardware vector and vs MPEG-2 over
  byte-swapped words (split mid-word).
- **Explain**: shift detection (+/− shifts, no false positives on random data or
  fill), the demo builds' +64 insertion, string and word changes.

## Beyond STM32: public corpus, ground-truth pairs, Universal Hex

The firmware on this machine is all STM32. To test Hex Flex as a general Intel HEX tool:

- **Public corpus** (`tests/tools/fetch_external.py`): 52 files from public GitHub
  repositories, pinned to a commit with SHA-256 in `test_output/external/manifest.json`
  (gitignored; licences vary, never committed). AVR (Arduino bootloaders, Optiboot,
  Teensy 2), Cortex-M (Teensy 3.x/LC/4.x, nRF52 MBR and SoftDevices, CH32F103), RISC-V
  (CH32V003), MIPS (PIC32), PIC16/PIC18, 8051 (Keil/SDCC) and micro:bit Universal Hex.
  `tests/unit/external.test.ts`: every file opens without errors, `detectArch` is right
  for every file, and real version pairs (s140 7.2.0→7.3.0, Teensy 3.5/3.6, Optiboot
  328/1280, Teensy 2/2++, CH32V003 games, PIC32 bootloaders) classify with no fix-ups on
  non-ARM code. Uses `GITHUB_TOKEN` or the `gh` CLI's token when available.
- **Ground-truth pairs** (`tests/unit/pairs.test.ts`): v1/v2 builds with known changes —
  an inserted function (everything after it moves and re-links), a changed constant, an
  edited table entry, a new version string, a config byte. `build_arm_pairs.py` compiles
  them with arm-none-eabi-gcc (Cortex-M4 small/large, Cortex-M0+, ARM7TDMI A32) and takes
  the changed objects' ranges from the symbol table; `gen_pairs.py` synthesises 8051, AVR,
  PIC18 (config words at 0x300000), PowerPC (big-endian, 0xFFF00000), RISC-V and x86 real
  mode (02 records) with each architecture's call and pointer encoding. The invariant:
  every intentional change has a byte shown as a real change in a visible region.
- **Universal Hex** (`tests/unit/universal.test.ts`): random image pairs written with the
  micro:bit Foundation's `createUniversalHex` (blocks and sections formats) are extracted
  exactly per board; the published combined fixtures equal both their single-board source
  files and the library's own `separateUniversalHex`.

What this found and fixed: Thumb re-link decoding produced coincidental fix-ups on AVR
code (AVR CALL opcodes look like the first half of a Thumb BL) → architecture gating; an
edited table of address-like values vouched for its own delta → one vote per region;
a 2-byte constant change inside moved code was hidden by the 1 % residual allowance →
residual must be zero; short regions of repetitive code got false shifts → moved needs
≥ 64 bytes; Cortex-M detection missed nRF51 (vectors behind the MBR) and i.MX RT (no
flash vector table) → `findCortexM`; Universal Hex files produced thousands of
unknown-type warnings and merged both images → Universal Hex support.

## Cross-validation (`tests/tools/cross_validate.py`)

Runs the `hexflex` CLI on every unique file (by content hash) found in the real
firmware folders listed in `tests/real_corpus.local.json` (here: production builds and
the STM32Cube repository, files up to 120 MB), the synthetic corpus and the public
corpus, then compares:

- **intelhex** — runs, SHA-256 of each run, start address (files ≤ 25 MB)
- **srec_info** — defined ranges, execution start address
- **objcopy** — SHA-256 of the flat binary with 0x00 fill (spans ≤ 64 MB)

Latest result: **228 files (incl. the 52 public ones), no unexplained mismatches** (Universal Hex files are skipped here: no general tool reads types 0A–0E). Unit + property tests: 258; E2E: 72 (Chromium). Known, documented
differences (recorded as `expected-deviation` / `skipped` by the script):

| Case | Hex Flex | intelhex | srec_info | objcopy |
|---|---|---|---|---|
| 02 record crossing 64 KiB | wraps (spec) | no wrap | wraps | no wrap |
| 04 after 02 / 02 after 04 | replaces base (spec) | replaces | replaces | **adds** bases |
| UTF-8 BOM / indented records | accepted | rejects | rejects | rejects |
| CR-only line endings | accepted | accepted | rejects | accepted |
| overlapping records | warning, later wins | rejects | warns | accepts |

## End-to-end (`tests/e2e`)

Serves `dist/` from an in-process HTTP server; each test gets a fresh browser
context and fails on any console error. Highlights:

- File facts, CRC-32 and 30+ random bytes compared with intelhex.
- Goto syntaxes (`0x…`, `…h`, `0800_0300`, `#dec`, `+/-` relative, sums), holes and
  out-of-range messages, keyboard navigation across gap rows, mouse selection,
  clipboard contents, live checksums of a selection.
- Search counts vs Python `bytes.count`, strings filter, blocks vs intelhex
  segments merged < 1 KiB, vector-table detection, minimap/ribbon navigation.
- Compare stats vs a naive Python diff (strict and pad mode), region navigation,
  metadata-only differences (one byte + a missing start record), swap, identical files.
- Every fatal file of the synthetic corpus shows the right line/column with the bad
  field highlighted; lenient retry; warnings land on the Problems tab.
- Paste, drag-and-drop (one file → view, two → compare), palette, help, responsive
  layouts (390 / 820 / 1280 px, no horizontal scroll), offline reload via the
  service worker, **zero network requests** while working, and axe-core
  (no serious/critical violations).

Accessibility exclusions (intentional, tested by the "byte colours off" path): the
landing page's decorative hex art (`aria-hidden`), and erased (0xFF) / undefined
cells, which are de-emphasised by design. With byte-class colours turned off every
cell renders at full text contrast.

## Running everything

```bash
npm ci && uv sync
uv run python tests/tools/gen_corpus.py      # synthetic corpus → test_output/corpus
uv run python tests/tools/gen_pairs.py        # synthetic non-ARM pairs → test_output/pairs
uv run python tests/tools/build_arm_pairs.py  # gcc-built ARM pairs (needs arm-none-eabi-gcc)
uv run python tests/tools/fetch_external.py   # public corpus → test_output/external
npm test                                      # unit + property + corpus + pairs + public
npm run build:cli && uv run python tests/tools/cross_validate.py
npm run build && uv run pytest                # E2E (~90 s)
```

Tests marked `real` skip automatically when the proprietary firmware corpus is not
on the machine.
