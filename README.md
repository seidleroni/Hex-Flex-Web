# Hex Flex

A browser-based viewer and diff tool for Intel Hex firmware files. Everything runs locally in your browser (files are never uploaded anywhere), and it works offline.

**[Open Hex Flex](https://seidleroni.github.io/Hex-Flex-Web/)**

## Why I built this

In embedded work, I deal with Intel Hex files all the time. For years the best tool I had for looking inside one was Segger's J-Flash utility, which is okay for viewing a file but doesn't help much when you want to compare two builds. I'd been wanting to build my own viewer and diff tool for a long time, and this is the result.

## What it does

- **View large hex files smoothly:** Virtualized hex grid that handles big firmware images without bogging down, with color coding for `0x00`, erased `0xFF`, printable text, and data.
- **Memory overview:** A minimap and address ribbon so you can see at a glance where code, data, and erased flash live across the address space, plus an STM32 flash sector map.
- **Inspect and verify:** Data inspector (integers and floats, little/big endian), live CRCs over any selection (including STM32 hardware CRC), Cortex-M vector table detection, string extraction, and hex/text search.
- **Compare two builds:** Side-by-side locked hex grids that highlight real changes between two hex files, filter out noise from shifted blocks or Cortex-M re-link updates, and export diff reports as Markdown or CSV.
- **Copy and export:** Copy selections as hex, C arrays, Python bytes, Base64, or text, or export blocks to `.bin` or `.hex`.
- **Command-line tool:** The same parsing and diff engine is also available as a Node CLI (`npm run build:cli` then `node dist-cli/hexflex.mjs info|diff|dump|convert|crc`).

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+K` | Command palette |
| `Ctrl+O` / `Ctrl+G` / `Ctrl+F` | Open / go to address / find |
| `N` / `Shift+N` | Next / previous difference (Compare mode) |
| `?` | Show all shortcuts |

## Running locally

```bash
npm ci && uv sync                 # Node deps + Python test deps
npm run dev                       # Local dev server (http://localhost:5173)
npm test                          # Unit tests (Vitest)
npm run build && uv run pytest    # Production build + browser tests (Playwright)
```

More details live in `docs/v2/` ([architecture](docs/v2/ARCHITECTURE.md), [user guide](docs/v2/USER_GUIDE.md), [testing](docs/v2/TESTING.md), [performance](docs/v2/PERFORMANCE.md)). Earlier React and Blazor versions are kept in `legacy/` for reference.

## License

MIT
