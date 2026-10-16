# Hex Flex — User Guide

## Opening files

- **Drop** one or more `.hex` / `.srec` files anywhere on the page, use **Open** (`Ctrl O`),
  or **paste** HEX text (`Ctrl V` outside a text field).
- One file opens in **View**. Two files open in **Compare** — the older file (by
  modification time) becomes **A**, the newer **B**.
- No file handy? The start page lists two synthetic sample builds (`hexflex_demo_v1.0.0.hex`,
  `hexflex_demo_v1.1.0.hex`): open one, or compare the pair.
- The app starts in the dark theme; the sun/moon button in the top bar switches it (remembered
  per browser).

Files never leave your machine. Parsing happens in a background thread, and after the
first visit the app works offline.

### Files that continue after their end-of-file record
Some vendor "FULL" images are several HEX files joined together, each ending with its
own EOF record. The Intel HEX specification (and tools such as intelhex and SRecord)
stop at the first EOF, which can silently drop most of the firmware. Hex Flex tells you
how many lines of records follow the EOF and offers **Include them** (in a toast and on
the Problems tab): the file is re-read as concatenated images, each EOF resetting the
address base, and the first image's entry point is kept. The File tab then shows
"N concatenated images". CLI: `hexflex info --all file.hex`.

### micro:bit Universal Hex
A Universal Hex holds one image per micro:bit board (V1 and V2) in one file, using
record types 0A–0E. Hex Flex shows the first board's image and says so in a notice; the
File tab lists every image (board ID and size), and clicking one shows it. In Compare a
small selector next to each file name picks the image. CLI: `hexflex info --board 9903
file.hex` (hex board ID).

### When a file is broken

Hex Flex validates every record. If one is malformed you get the file name, line and
column, the offending line with the bad field highlighted, and a plain explanation
("Checksum is 0x00 but the record adds up to 0x5A").

**Open anyway (lenient)** skips malformed records, keeps the data of records whose only
problem is the checksum, and lists everything on the **Problems** tab.

Non-fatal issues — missing end-of-file record, data after it, overlapping records,
unknown record types, wrapped addresses — never block loading; they appear on the
Problems tab and the file chip shows a warning count.

## View

```
┌ top bar: mode · go to address · open · palette · theme ────────────────────────────┐
│ file chip   ═══ address ribbon (blocks to scale, gaps compressed) ═══   Class|Entropy │
├ sidebar ────────┬ hex grid ─────────────────────────────────────┬ map ┬ inspector ──┤
│ File · Blocks · │ address  00 01 … 0F   ASCII                   │     │ cursor      │
│ Strings ·       │                                               │     │ selection   │
│ Search ·        │                                               │     │ copy/export │
│ Problems        │                                               │     │             │
└─ status bar: cursor · value · selection · block · parse time ──────────────────────┘
```

### The grid
- Bytes are coloured by class: **0x00** grey, **0xFF** (erased) dim, **printable ASCII**
  amber, everything else bright. Turn this off from the palette ("Toggle byte-class colours").
- `··` marks addresses not present in the file. A hole of one or more whole rows
  collapses into a **gap row** that states the exact undefined range.
- Click to place the cursor; **Shift+click**, drag or **Shift+arrows** to select.
  Arrows, PgUp/PgDn, Home/End and Ctrl+Home/End move the cursor (gap rows are skipped).
- Scroll with the wheel or trackpad (**Shift** scrolls 10× faster), or drag the
  **minimap** on the right — it is the scrollbar.
- On narrow screens the grid switches to 8 bytes per row, and the sidebar and inspector
  open as drawers from the buttons in the file bar.

### Go to
`Ctrl G` focuses the address box. It accepts `0x08001000`, `08001000`, `0800_1000`,
`8001000h`, decimal `#4096`, sums like `0x08000000+0x200`, and relative moves `+0x40`,
`-16`. Addresses in holes or outside the file are explained in a toast.

### Sidebar
- **File** — format, size, lines and line endings, record counts by type, range, data
  size, span and fill, blocks and runs, start address, content mix and entropy, CRC-32
  of the image and SHA-256 of the file (click to copy), byte histogram.
- **Blocks** — contiguous data (holes under 1 KiB merged) with size, holes, CRC-32 and,
  where present, the Cortex-M vector table (SP and reset handler — click to jump).
  Double-click a block to select it. *Payload regions* list the non-0xFF content when it
  differs from the blocks (useful for padded images).
- **Flash sectors** (top of the Blocks tab) — a defrag-style map of the device's flash
  sectors. *Auto* picks an STM32 preset from the image's address range; choose another
  (STM32F7 single/dual bank, F74x, F4, F42x, H7, L4) or *None*. Cells fill with the
  programmed (non-0xFF) share of each sector; data outside the map is flagged. Click a
  sector to jump to it.
- **Strings** — printable runs (minimum length adjustable) with a filter; click to select.
- **Search** — hex patterns (`DE AD ?? EF`, `?` wildcards a nibble) or text (optionally
  case-insensitive). `F3` / `Shift F3` step through matches in the grid.
- **Problems** — every diagnostic with its source line.

### Inspector
- **Cursor**: the value at the cursor as u8…u64, i8…i64, f32/f64 and binary, in
  little- or big-endian. Click a value to copy it.
- **Selection**: range, length and live checksums (CRC-32, STM32 hardware CRC,
  CRC-16/CCITT, Sum-8 by default; "All checksums" shows 17). Undefined bytes count as 0xFF.
- **Copy as** hex, compact hex, C array, Python bytes, Base64 or ASCII.
- **Export** the selection (or the current block) as `.bin` (holes filled with 0xFF),
  `.hex` or `.srec`.

### Overview colours
**Class** mixes the byte-class colours, brightened by entropy. **Entropy** uses a
viridis ramp: low (tables, repetitive code) dark blue → high (compressed or encrypted
data, signatures) yellow; pure 0xFF/0x00 fill stays grey.

### Links
The URL keeps the cursor and selection (`#a=8000123&s=8000120-800012F`). Paste the link
in a ticket; whoever opens it and loads the same file lands on the same bytes.

## Compare

- **A** is on the left, **B** on the right; rows are locked together. Swap with the ⇄
  button. Replace either file from the setup screen.
- Header chips: bytes **modified** (both files, different values), **added** (only in B),
  **removed** (only in A), and the number of change regions — with how many are *real*.
- **File info** lists file-level differences: start address, end-of-file record,
  records, line endings, problems, hashes. A warning chip appears when an important one
  differs, even if every byte is identical.

### Change regions and classes
Changes closer than *group ≤ N bytes* (default 16) form a region. Each region is
classified:

| class | meaning |
|---|---|
| **edit** | bytes changed in place — read these |
| **text** | a printable string changed (shows old → new) |
| **added** / **removed** | data only in B / only in A |
| **moved** | most of the region is A's content shifted by a constant offset — something was inserted or removed earlier — and nothing else changed (calls re-linked to moved functions are ignored). If real bytes differ even after aligning, the region is an **edit** and the lens says so |
| **fix-up** | every change is a Thumb-2 BL/B.W whose target moved, or a pointer/offset shifted by a delta that recurs across the diff (Cortex-M code only — see below) |
| **padding** | only one side has bytes here and they are 0xFF/0x00 |

**Re-link detection is only for Cortex-M.** Fix-ups decode Thumb-2 branches and
Cortex-M address ranges, which mean nothing in other code (AVR call opcodes, for
example, look like half a Thumb BL). Hex Flex turns it on when either file has a
Cortex-M vector table (at a block start, or behind a boot header such as the nRF51 MBR)
or an i.MX RT boot header; the region list says which. For other architectures every
changed byte is an edit or text change. *Moved* detection works for any architecture,
but a region is only called moved when it is at least 64 bytes and every byte is
explained by the shift.

Click the class chips to filter (Alt+click shows one class only), or use **Hide moved /
fix-up / padding**. `N` / `Shift N` step through the regions currently shown. In the
grid, real changes are amber/green/red; moved and fix-up bytes are muted violet/blue.

The **lens** on the right explains the region under the cursor (moved by how much,
which branch was re-linked, old/new string or word) and shows A and B bytes side by side.

### Flash sectors to reprogram
The top of the Compare sidebar shows the flash sector map with every sector that
contains a change highlighted — "3 of 12 sectors change · 640 KiB to erase and
reprogram". This is what a partial or over-the-air update would have to rewrite.
`hexflex diff a.hex b.hex --flash auto` prints the same list.

### Reports
**Report** downloads a Markdown summary (file facts, file-level differences, flash sectors
to reprogram, and the table of real changes) ready to paste into a ticket or review.
**CSV** downloads every change region with its class, counts and note.

### Missing = FF
Erased flash reads 0xFF. With **missing = FF**, a byte present in only one file counts as
unchanged when it is 0xFF, so a padded build compares equal to an unpadded one; real
content present on one side only is still added/removed.

## Command palette
`Ctrl K` opens a palette of every command; typing an address offers "Go to …", and any
other text offers "Find …".
