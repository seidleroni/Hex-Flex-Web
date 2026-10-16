# Hex Flex

**A fast, precise, private viewer and diff tool for Intel HEX and Motorola S-record firmware images.**
Everything runs in your browser — files are parsed in a background thread and never uploaded.
It also works offline.

**[Open Hex Flex](https://seidleroni.github.io/Hex-Flex-Web/)**

## What it does

**View** a firmware image
- Virtualised hex grid that stays at 60 fps on images of any size (a 117 MB HEX file opens in under a second).
- Byte-class colouring (0x00, erased 0xFF, printable text, everything else) and an
  overview minimap coloured by byte class or entropy — code, tables, strings and
  compressed/encrypted data are visible at a glance.
- Address ribbon: every block to scale across the address space, gaps compressed.
- Flash sector usage map, blocks with CRC-32, payload regions (ignoring 0xFF padding), Cortex-M vector
  table detection, strings, hex/text search with wildcards, byte histogram.
- Data inspector (u8…u64, i8…i64, f32/f64, LE/BE), live checksums of any selection
  (CRC-32, **STM32 hardware CRC**, CRC-32C/MPEG-2/BZIP2, CRC-16 variants, CRC-8, sums).
- Copy as hex / C array / Python bytes / Base64 / text; export a selection or block as
  `.bin`, `.hex` or `.srec`.
- Go to anything: `0x08001000`, `0800_1000`, `8001000h`, `#4096`, `+0x40`, `0x08000000+0x200`.

**Compare** two builds
- Side-by-side A | B grids with rows locked together.
- Change regions **classified** so the real changes stand out:
  *moved* content (code shifted by an insertion — detected automatically),
  *re-link fix-ups* (Thumb-2 BL/B.W targets and pointers changed by recurring deltas),
  *text* changes, *padding*, *added*, *removed* and genuine *edits*.
  On real consecutive builds this turns 309 regions into the 9 that matter.
  Re-link detection runs only for Cortex-M code (detected from the vector table or boot
  header); for AVR, PIC, 8051, RISC-V, MIPS, x86 … every changed byte stays visible.
- **Flash sector map** (STM32 presets): which sectors an update must erase and reprogram.
- Metadata diff: start address, EOF record, record layout, problems — catches builds
  whose bytes are identical but whose HEX files are not.
- "Missing = 0xFF" mode for erased-flash comparisons of padded vs unpadded images.
- One-click Markdown report and CSV of all change regions.

**Exact** parsing
- Intel HEX record types 00–05 with spec-exact 02/04 addressing (including the 64 KiB
  segment wrap) and S19/S28/S37.
- micro:bit **Universal Hex** (record types 0A–0E): pick the V1 or V2 image.
- Every problem is reported with line, column and the offending field highlighted;
  damaged files can be opened in lenient mode.
- Cross-validated against Python `intelhex`, SRecord and GNU `objcopy` on 176 real and
  synthetic files.

## Keyboard

| | |
|---|---|
| `Ctrl K` | command palette | 
| `Ctrl O` / `Ctrl G` / `Ctrl F` | open / go to / find |
| arrows, `PgUp`/`PgDn`, `Home`/`End` | move the cursor (`Shift` extends the selection) |
| `Ctrl C` / `Ctrl Shift C` | copy as hex / as text |
| `N` / `Shift N` | next / previous change region (Compare) |
| `?` | all shortcuts |

## Command-line tool

The same core ships as a Node CLI:

```bash
npm run build:cli
node dist-cli/hexflex.mjs info firmware.hex            # facts, blocks, CRC, problems (--json)
node dist-cli/hexflex.mjs diff old.hex new.hex         # stats + classified regions (--json, --pad FF, --only edit)
node dist-cli/hexflex.mjs dump firmware.hex --from 0x08000000 --to 0x08000100
node dist-cli/hexflex.mjs convert firmware.hex --to bin --fill FF --out fw.bin
node dist-cli/hexflex.mjs crc firmware.hex --algo crc32-stm32
```

## Development

```bash
npm ci && uv sync                 # Node deps + Python test deps (uv)
npm run dev                       # http://localhost:5173
npm test                          # unit + property tests (Vitest)
npm run build && uv run pytest    # production build + end-to-end tests (Playwright)
```

- Architecture: [docs/v2/ARCHITECTURE.md](docs/v2/ARCHITECTURE.md)
- Testing: [docs/v2/TESTING.md](docs/v2/TESTING.md)
- Performance: [docs/v2/PERFORMANCE.md](docs/v2/PERFORMANCE.md)
- User guide: [docs/v2/USER_GUIDE.md](docs/v2/USER_GUIDE.md)
- Requirements and plan: [docs/v2/PLAN.md](docs/v2/PLAN.md)

The previous React app and the Blazor port live in `legacy/` for reference.

## License

MIT
