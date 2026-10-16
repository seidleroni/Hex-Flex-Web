"""Performance benchmark: Hex Flex v2 vs the legacy React and Blazor apps.

Measures, per app and file:
  cold_ms      navigation → app ready (landing usable)
  code_kb      decoded JS/CSS/WASM bytes loaded for the landing page
  open_ms      file chosen → first data rows rendered (wall clock from Playwright)
  scroll       continuous wheel scrolling for 3 s: frame-interval p50 / p95 / max,
               % of frames slower than 20 ms, long tasks (> 50 ms)
  goto_ms      typed address → that row rendered (v2 only: legacy apps have no comparable box)
  compare_ms   two files chosen → comparison rendered

Usage:
  npm run build                      # v2 → dist/
  (cd legacy/react && npm run build) # legacy React → legacy/react/dist
  dotnet publish legacy/blazor/HexFlex.Blazor -c Release -o <dir>   # optional
  uv run python tests/perf/bench.py [--blazor <publish dir>] [--apps v2,react,blazor] [--big]

Writes test_output/perf/bench.json and docs-ready markdown to test_output/perf/bench.md.
"""

from __future__ import annotations

import argparse
import functools
import http.server
import json
import statistics
import sys
import threading
import time
from pathlib import Path

from playwright.sync_api import Page, sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import local_corpus  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "test_output" / "perf"
# Real files come from tests/real_corpus.local.json (see the example next to it).
FILES = {
    "2MB": local_corpus.real_file("build_b"),
    "5MB-padded": local_corpus.real_file("padded"),
}
BIG = local_corpus.big_file()
CMP = (local_corpus.real_file("build_a"), local_corpus.real_file("build_b"))


class Handler(http.server.SimpleHTTPRequestHandler):
    """Static server with SPA fallback (Blazor routes like /compare)."""

    def log_message(self, *a):
        pass

    def handle(self):
        try:
            super().handle()
        except ConnectionError:
            pass

    def send_head(self):
        path = Path(self.translate_path(self.path))
        if not path.exists() and "." not in Path(self.path.split("?")[0]).name:
            self.path = "/index.html"
        return super().send_head()


def serve(directory: Path) -> str:
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=str(directory)))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    # 127.0.0.1, not "localhost": on Windows the latter tries ::1 first and adds ~300 ms per request.
    return f"http://127.0.0.1:{httpd.server_address[1]}/"


# ─────────────────────── per-app adapters ───────────────────────

APPS = {
    "v2": {
        "dir": ROOT / "dist",
        "landing": "h1",
        "ready": ".hg-row .hg-addr",
        "scroll_el": ".hg-vp",
        "rows_root": ".hg-vp",
        "cmp_ready": "[data-testid=cmp-stats]",
    },
    "react": {
        "dir": ROOT / "legacy" / "react" / "dist",
        "landing": "text=Click to upload",
        "ready": "text=0x08000000",
        "scroll_el": None,
        "rows_root": "[aria-label='Memory Map']",
        "cmp_ready": "text=Bytes Modified",
    },
    "blazor": {
        "dir": None,
        "landing": ".upload-zone",
        "ready": "[data-testid=data-row]",
        "scroll_el": ".hex-viewer-scroll",
        "rows_root": ".hex-viewer-scroll",
        "cmp_ready": "text=Bytes Modified",
    },
}

FRAME_JS = """(ms) => new Promise(resolve => {
  const t = []; const longTasks = [];
  let obs = null;
  try { obs = new PerformanceObserver(l => { for (const e of l.getEntries()) longTasks.push(e.duration); });
        obs.observe({ type: 'longtask', buffered: false }); } catch {}
  const start = performance.now();
  function f(now) { t.push(now); if (now - start < ms) requestAnimationFrame(f);
    else { obs && obs.disconnect(); resolve({ frames: t, longTasks }); } }
  requestAnimationFrame(f);
})"""

LARGEST_SCROLLER_JS = """() => { let best = null, bh = 0;
  for (const el of document.querySelectorAll('*')) {
    const s = getComputedStyle(el); if (!/(auto|scroll)/.test(s.overflowY)) continue;
    if (el.scrollHeight > el.clientHeight * 2 && el.clientHeight * el.clientWidth > bh) { bh = el.clientHeight * el.clientWidth; best = el; } }
  if (!best) return null; const r = best.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }"""


def frame_stats(frames: list[float], long_tasks: list[float]) -> dict:
    d = [b - a for a, b in zip(frames, frames[1:])]
    if not d:
        return {}
    d_sorted = sorted(d)
    return {
        "frames": len(d),
        "p50": round(statistics.median(d), 1),
        "p95": round(d_sorted[int(len(d) * 0.95) - 1], 1),
        "max": round(d_sorted[-1], 1),
        "slow_pct": round(100 * sum(1 for x in d if x > 20) / len(d), 1),
        "long_tasks": len(long_tasks),
        "long_task_max": round(max(long_tasks), 1) if long_tasks else 0,
    }


TOP_ADDR_JS = """(root) => { // lowest row-address label visible inside the app's grid container
  let best = Infinity;
  const host = document.querySelector(root);
  if (!host) return null;
  for (const el of host.querySelectorAll('span, div, td')) {
    if (el.children.length > 1) continue;
    const t = (el.dataset && el.dataset.address) || el.textContent.trim();
    if (!/^(0x)?[0-9A-F]{8}$/.test(t)) continue;
    const r = el.getBoundingClientRect();
    if (r.height === 0 || r.bottom < 120 || r.top > window.innerHeight - 40 || getComputedStyle(el.closest('[style*=display]') || el).display === 'none') continue;
    best = Math.min(best, parseInt(t.replace('0x', ''), 16)); }
  return best === Infinity ? null : best; }"""


def scroll_bench(page: Page, app: dict) -> dict:
    if app["scroll_el"]:
        box = page.locator(app["scroll_el"]).first.bounding_box()
        pos = {"x": box["x"] + box["width"] / 2, "y": box["y"] + box["height"] / 2}
    else:
        pos = page.evaluate(LARGEST_SCROLLER_JS)
    if not pos:
        return {"error": "no scroll container"}
    page.mouse.move(pos["x"], pos["y"])
    start_addr = page.evaluate(TOP_ADDR_JS, app["rows_root"])
    handle = page.evaluate_handle(FRAME_JS, 3000)
    t_end = time.perf_counter() + 3.0
    wheels = 0
    while time.perf_counter() < t_end:
        page.mouse.wheel(0, 240)
        wheels += 1
    res = handle.json_value()
    page.wait_for_timeout(200)
    end_addr = page.evaluate(TOP_ADDR_JS, app["rows_root"])
    st = frame_stats(res["frames"], res["longTasks"])
    st["wheel_events"] = wheels
    st["scrolled_bytes"] = (end_addr - start_addr) if start_addr is not None and end_addr is not None else None
    return st


def code_kb(page: Page) -> float:
    total = page.evaluate(
        """() => performance.getEntriesByType('resource').concat(performance.getEntriesByType('navigation'))
            .filter(e => /\\.(js|mjs|css|wasm|dll|dat|blat)(\\?|$)/.test(e.name) || e.initiatorType === 'script')
            .reduce((s, e) => s + (e.decodedBodySize || 0), 0)"""
    )
    return round(total / 1024, 1)


THROTTLE = 1


def new_page(browser):
    """Fresh context + page, with optional CDP CPU throttling (simulates a slower laptop)."""
    ctx = browser.new_context(viewport={"width": 1600, "height": 950})
    page = ctx.new_page()
    if THROTTLE > 1:
        cdp = ctx.new_cdp_session(page)
        cdp.send("Emulation.setCPUThrottlingRate", {"rate": THROTTLE})
    return ctx, page


def bench_app(name: str, app: dict, browser, files: dict[str, Path], big: bool) -> dict:
    url = serve(app["dir"])
    out: dict = {"app": name, "throttle": THROTTLE}
    # Cold load (fresh context each time, 3 runs)
    colds = []
    for _ in range(3):
        ctx, page = new_page(browser)
        page.goto(url)
        page.wait_for_selector(app["landing"], timeout=60_000)
        colds.append(page.evaluate("performance.now()"))
        if "code_kb" not in out:
            page.wait_for_timeout(500)
            out["code_kb"] = code_kb(page)
        ctx.close()
    out["cold_ms"] = round(statistics.median(colds))

    for label, path in files.items():
        if not path.exists():
            continue
        ctx, page = new_page(browser)
        page.goto(url)
        page.wait_for_selector(app["landing"], timeout=60_000)
        page.wait_for_timeout(300)
        t0 = time.perf_counter()
        page.locator("input[type=file]").first.set_input_files(str(path))
        try:
            page.wait_for_selector(app["ready"], timeout=120_000)
            out[f"open_ms[{label}]"] = round((time.perf_counter() - t0) * 1000)
            page.wait_for_timeout(500)
            out[f"scroll[{label}]"] = scroll_bench(page, app)
            if name == "v2":
                lat = []
                for a in ("0x08100000", "0x08000040", "0x081FFC20", "0x08080000"):
                    t1 = time.perf_counter()
                    page.locator("#goto").fill(a)
                    page.locator("#goto").press("Enter")
                    page.wait_for_function(f"document.querySelector('[data-testid=status]').dataset.cursor == {int(a, 16)}")
                    lat.append((time.perf_counter() - t1) * 1000)
                out[f"goto_ms[{label}]"] = round(statistics.median(lat))
        except Exception as e:  # noqa: BLE001
            out[f"open_ms[{label}]"] = f"failed: {type(e).__name__}"
        ctx.close()

    # Compare
    if all(p.exists() for p in CMP):
        ctx, page = new_page(browser)
        page.goto(url if name != "blazor" else url + "compare")
        page.wait_for_selector(app["landing"], timeout=60_000)
        if name == "react":
            page.locator("button", has_text="Compare").first.click()
        if name == "v2":
            t0 = time.perf_counter()
            page.locator("input[type=file]").first.set_input_files([str(p) for p in CMP])
        else:
            page.wait_for_timeout(300)
            t0 = time.perf_counter()
            page.locator("input[type=file]").nth(0).set_input_files(str(CMP[0]))
            page.wait_for_timeout(50)
            page.locator("input[type=file]").last.set_input_files(str(CMP[1]))
        try:
            page.wait_for_selector(app["cmp_ready"], timeout=120_000)
            out["compare_ms"] = round((time.perf_counter() - t0) * 1000)
            page.wait_for_timeout(500)
            out["scroll[compare]"] = scroll_bench(page, app)
        except Exception as e:  # noqa: BLE001
            out["compare_ms"] = f"failed: {type(e).__name__}"
        ctx.close()

    if big and BIG.exists():
        ctx, page = new_page(browser)
        page.goto(url)
        page.wait_for_selector(app["landing"], timeout=60_000)
        t0 = time.perf_counter()
        page.locator("input[type=file]").first.set_input_files(str(BIG))
        try:
            page.wait_for_selector(app["ready"], timeout=180_000)
            out["open_ms[120MB]"] = round((time.perf_counter() - t0) * 1000)
            page.wait_for_timeout(500)
            out["scroll[120MB]"] = scroll_bench(page, app)
            try:
                out["heap_mb[120MB]"] = round(page.evaluate("performance.memory.usedJSHeapSize") / 1048576)
            except Exception:  # noqa: BLE001
                pass
        except Exception as e:  # noqa: BLE001
            out["open_ms[120MB]"] = f"failed/timeout: {type(e).__name__}"
        ctx.close()
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--apps", default="v2,react,blazor")
    ap.add_argument("--blazor", help="Blazor publish dir (contains wwwroot)")
    ap.add_argument("--big", action="store_true", help="also open the 120 MB STM32Cube image")
    ap.add_argument("--throttle", type=int, default=1, help="CPU throttling rate (e.g. 4 = 4x slower)")
    ap.add_argument("--out", default="bench", help="output file stem in test_output/perf")
    args = ap.parse_args()
    global THROTTLE
    THROTTLE = args.throttle
    if args.blazor:
        APPS["blazor"]["dir"] = Path(args.blazor) / "wwwroot"
    OUT.mkdir(parents=True, exist_ok=True)
    results = []
    with sync_playwright() as p:
        browser = p.chromium.launch()
        for name in args.apps.split(","):
            app = APPS[name]
            if not app["dir"] or not Path(app["dir"]).exists():
                print(f"skip {name}: not built")
                continue
            print(f"benchmarking {name}…", flush=True)
            r = bench_app(name, app, browser, FILES, args.big)
            print(json.dumps(r, indent=1), flush=True)
            results.append(r)
        browser.close()
    (OUT / f"{args.out}.json").write_text(json.dumps(results, indent=1), encoding="utf-8")
    # Markdown table
    keys = sorted({k for r in results for k in r if k != "app"}, key=lambda k: (not k.startswith("cold"), k))
    lines = ["| metric | " + " | ".join(r["app"] for r in results) + " |", "|---|" + "---|" * len(results)]
    for k in keys:
        cells = []
        for r in results:
            v = r.get(k, "—")
            if isinstance(v, dict):
                v = (
                    f"p95 {v.get('p95')} / max {v.get('max')} ms · {v.get('wheel_events')} wheel events handled · {v.get('long_tasks')} long tasks"
                    if "p50" in v
                    else v.get("error", "—")
                )
            cells.append(str(v))
        lines.append(f"| {k} | " + " | ".join(cells) + " |")
    (OUT / f"{args.out}.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines))


if __name__ == "__main__":
    main()
