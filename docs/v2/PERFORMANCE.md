# Hex Flex v2 — Performance

Measured with `tests/perf/bench.py` (Playwright, Chromium) against the v2 build, the
legacy React app (`legacy/react`, React 19 from esm.sh + Tailwind CDN, as deployed) and
the legacy Blazor WASM port (`legacy/blazor`, Release publish). Same machine, same
files, each app served from a local static server on `127.0.0.1`.

## Method

| metric | meaning |
|---|---|
| cold start | navigation → landing page usable (median of 3 fresh contexts) |
| code loaded | decoded JS/CSS/WASM bytes for the landing page |
| open | file chosen → first data row rendered (wall clock, includes Playwright's file transfer) |
| compare | two files chosen → comparison rendered |
| scroll | 3 s of continuous wheel input over the grid: frame-interval p95, wheel events the app absorbed, long tasks (> 50 ms) |
| go to | address typed → cursor there (v2 only) |
| heap | JS heap after opening the 120 MB file |

Files: a real 1.8 MB STM32F7 package (`2MB`), a 4.9 MB fully padded package
(`5MB-padded`), two consecutive real builds (compare), and a 117 MB STM32Cube demo image
(`120MB`).

## Results — normal speed

| | v2 | legacy React | legacy Blazor |
|---|---|---|---|
| Cold start | **202 ms** | 357 ms | 623 ms |
| Open 1.8 MB package | **140 ms** | 195 ms | 243 ms |
| Open 4.9 MB padded package | **138 ms** | 240 ms | 347 ms |
| Compare two 1.8 MB builds | **233 ms** | 357 ms | 360 ms |
| Open 117 MB image | **840 ms** | 3,623 ms | can't open (10 MB cap) |
| Heap after opening 117 MB | **133 MB** | 954 MB | — |
| Code loaded (decoded) | 243 KB | 82 KB + React/Tailwind from CDN | 6.9 MB |
| Go to address | **36 ms** | — | — |
| Wheel events absorbed in 3 s of scrolling (1.8 MB) | **91** | 56 | 71 |
| Wheel events absorbed in 3 s of scrolling (compare) | **90** | 43 | 85 |
| Wheel events absorbed in 3 s of scrolling (117 MB) | **91** | 7 | — |

All three keep a 16.7 ms frame interval (60 fps) while scrolling on this machine; the
difference is how much input they absorb, especially on large files.

## Results — CPU throttled 4× (a typical laptop)

| | v2 | legacy React | legacy Blazor |
|---|---|---|---|
| Cold start | **693 ms** | 1,030 ms | 2,320 ms |
| Open 1.8 MB package | **518 ms** | 719 ms | 1,489 ms |
| Open 4.9 MB padded package | **584 ms** | 984 ms | 2,023 ms |
| Compare two 1.8 MB builds | **798 ms** | 1,927 ms | 2,067 ms |
| Go to address | **182 ms** | — | — |
| Wheel events absorbed in 3 s (1.8 MB) | **45** | 26 | 29 |
| Wheel events absorbed in 3 s (compare) | **45** | 16 | 30 |

## In-app timings (v2)

The app records `performance.mark`s (`hf:load-start`, `hf:read`, `hf:parsed`,
`hf:shown`), so time inside the app can be separated from harness overhead. For the
1.8 MB package: read 4 ms → worker parse + analysis ≈ 30 ms → grid painted ≈ 40 ms later
(two animation frames). The file's SHA-256 follows asynchronously. Core throughput (`npm run bench:core`, Node, warm):

| file | parse | blocks | payload | stats | CRC-32 |
|---|---|---|---|---|---|
| 1.8 MB package | 7.6 ms | <0.1 ms | 0.7 ms | 0.9 ms | 1.4 ms |
| 4.8 MB padded | 19.7 ms | <0.1 ms | 1.2 ms | 1.3 ms | 3.6 ms |
| 117 MB demo | 307 ms | <0.1 ms | 12.8 ms | 10.2 ms | 16.8 ms |

## What made the difference

- **No per-byte objects.** Extents + masks instead of a `Map` entry per byte (React) —
  the 120 MB file needs ~130 MB of heap instead of ~1 GB.
- **Parsing on bytes, off the main thread.** A lookup-table parser over the raw
  `Uint8Array` (no string splitting) in a Web Worker; the UI never blocks.
- **Deferred work.** The file's SHA-256 (≈ 5 ms/MB, blocking in Chrome) is computed
  after the parse reply; the minimap and ribbon are drawn after the grid's first paint.
- **Recycled DOM rows.** Scrolling rewrites only the rows that changed; no innerHTML
  rebuilds, no framework reconciliation in the hot path.
- **Custom scroll.** No multi-million-pixel elements, so file size never affects scroll.
- **Small payload.** No runtime download: ~66 KB JS + 9 KB CSS gzipped (Blazor: ~7 MB
  decoded runtime), fonts self-hosted and precached.

## Notes

- On this (fast) machine all three apps keep 60 fps while scrolling small files; the
  difference shows in how much input they absorb (wheel events handled) and on large
  files. The throttled run (4× slower CPU) approximates a typical laptop.
- The legacy Blazor app caps uploads at 10 MB and cannot open the 120 MB file.
- Timings vary ±10 % run to run; the JSON results are in `test_output/perf/`.
