# Hex Flex - Project Guidelines

## Project Overview

Hex Flex is a client-side Intel HEX / S-record viewer and comparator for firmware
engineers. **v2** (branch `branch/v2-revamp`) is a rewrite in TypeScript + Vite + Svelte 5
with a framework-free core, a Web Worker engine and a custom virtualised hex grid.
The previous React app and Blazor port are kept in `legacy/` for reference only.

Read `docs/v2/ARCHITECTURE.md` before changing core or grid code.

## Build & Run

```bash
npm ci && uv sync          # Node + Python (test) dependencies
npm run dev                # dev server, http://localhost:5173
npm run build              # production build → dist/
npm run build:cli          # Node CLI → dist-cli/hexflex.mjs
npm run check              # svelte-check (types)
```

## Package Management Philosophy

**Use `uv` for ALL Python packages and tooling.** Python dependencies are declared in
`pyproject.toml` so that `uv run python <script>` / `uv run pytest` resolve them
automatically — no `--with` flags.

**Use npm for the web app** (exact-pinned versions in package.json). `dotnet` is only
needed to build the legacy Blazor app for benchmarks.

Packages are cheap to add and remove.

## Testing Strategy

### Principles
1. **Do not assume things work just because they're implemented.** Verify everything.
2. **Test each piece before moving to the next.**
3. **Validate against established reference tools, not our own code.** Python `intelhex`,
   SRecord (`srec_info`) and GNU `objcopy` are the oracles; generators and naive
   reference models are written independently of the code under test.
4. **Use Playwright for all E2E/browser testing**, in Python via uv (`uv run pytest`).
5. **Screenshots are assertions.** Read them and check alignment, especially mixed states.

### Commands

```bash
uv run python tests/tools/gen_corpus.py                 # synthetic corpus → test_output/corpus
npm test                                                # unit + property + corpus (Vitest)
npm run build:cli && uv run python tests/tools/cross_validate.py   # 3-oracle cross-validation
npm run build && uv run pytest                          # E2E against dist/ (~90 s)
uv run python tests/perf/bench.py --big                 # performance (optionally vs legacy apps)
```

All test artifacts go in `test_output/` (gitignored). See `docs/v2/TESTING.md`.

### Test files
- Real firmware lives outside the repo (proprietary; `test_files/*.hex` is gitignored).
  Its location, and local oracle tool paths, go in `tests/real_corpus.local.json`
  (gitignored; copy `tests/real_corpus.example.json`). Tests marked `real` skip when a
  file is not configured. Never put real file names, paths or contents in tracked files —
  this repository is public.
- Never commit firmware files or put them in artifacts.

## Git Workflow

- **`master`** — deployed app (GitHub Pages via `.github/workflows/deploy.yml`).
- **`branch/v2-revamp`** — the v2 rewrite.
- **`branch/blazor-migration`** — the previous Blazor port (superseded).
- Commit frequently with messages that describe what and why.
- Do NOT push until the user has confirmed.

## Windows Notes
- Set `PYTHONIOENCODING=utf-8` for Python scripts that print Unicode.
- Serve test builds on `127.0.0.1`, not `localhost` — on Windows `localhost` tries IPv6
  first and adds ~300 ms per request to a Python http.server bound to IPv4.
- Use forward slashes in paths within scripts.
