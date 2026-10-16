"""Shared fixtures for the Hex Flex end-to-end suite.

The suite serves the production build (dist/) from an in-process HTTP server, so
run `npm run build` first. Expected values come from Python intelhex (ground truth),
never from the app itself.
"""

from __future__ import annotations

import functools
import http.server
import subprocess
import sys
import threading
from pathlib import Path

import pytest
from intelhex import IntelHex

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import local_corpus  # noqa: E402
from playwright.sync_api import Page, expect

ROOT = Path(__file__).resolve().parents[2]
DIST = ROOT / "dist"
CORPUS = ROOT / "test_output" / "corpus"
SHOTS = ROOT / "test_output" / "e2e"
# Very large image (STM32Cube "FULL" demo, ~117 MB); see tests/real_corpus.example.json.
STM32_BIG = local_corpus.big_file()


def real(role: str) -> Path:
    """A proprietary firmware file by role (tests/real_corpus.local.json); skips if absent."""
    p = local_corpus.real_file(role)
    if not p.exists():
        pytest.skip(f"real corpus file not configured or missing: {role}")
    return p


class _Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):  # noqa: D401 - silence
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def handle(self):
        try:
            super().handle()
        except ConnectionError:  # browser closed the socket mid-transfer (page navigated away)
            pass


@pytest.fixture(scope="session")
def base_url() -> str:
    if not (DIST / "index.html").exists():
        raise RuntimeError("dist/ missing — run `npm run build` first")
    handler = functools.partial(_Quiet, directory=str(DIST))
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    # 127.0.0.1 rather than localhost: Windows tries IPv6 first (~300 ms per request).
    yield f"http://127.0.0.1:{httpd.server_address[1]}/"
    httpd.shutdown()


@pytest.fixture(scope="session", autouse=True)
def corpus() -> Path:
    if not (CORPUS / "manifest.json").exists():
        subprocess.run([sys.executable, str(ROOT / "tests" / "tools" / "gen_corpus.py")], check=True)
    SHOTS.mkdir(parents=True, exist_ok=True)
    return CORPUS


@pytest.fixture
def browser_context_args(browser_context_args):
    return {**browser_context_args, "viewport": {"width": 1600, "height": 950}, "color_scheme": "dark"}


@pytest.fixture
def app(page: Page, base_url: str):
    """The app at its landing page; fails the test if the page logs errors."""
    errors: list[str] = []
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(base_url)
    expect(page.get_by_role("heading", name="See inside your firmware.")).to_be_visible()
    yield page
    assert not errors, f"console errors: {errors}"


# ───────────────────────── helpers ─────────────────────────


def open_files(page: Page, *paths: Path) -> None:
    page.locator("input[type=file]").first.set_input_files([str(p) for p in paths])


def wait_view(page: Page, name: str) -> None:
    expect(page.locator(".fname .name")).to_have_text(name, timeout=30_000)
    expect(page.locator(".hg-row").first).to_be_visible()


def wait_compare(page: Page) -> None:
    expect(page.get_by_test_id("cmp-stats")).to_be_visible(timeout=30_000)


def goto(page: Page, expr: str) -> None:
    box = page.locator("#goto")
    box.fill(expr)
    box.press("Enter")


def cursor(page: Page) -> int:
    return int(page.get_by_test_id("status").get_attribute("data-cursor"))


def cursor_value(page: Page) -> int:
    return int(page.get_by_test_id("status").get_attribute("data-cursor-value"))


def expect_cursor(page: Page, addr: int) -> None:
    expect(page.get_by_test_id("status")).to_have_attribute("data-cursor", str(addr))


@functools.lru_cache(maxsize=8)
def truth(path: Path) -> IntelHex:
    ih = IntelHex()
    ih.loadhex(str(path))
    return ih


def truth_blocks(ih: IntelHex, gap: int = 1024) -> list[tuple[int, int]]:
    out: list[list[int]] = []
    for s, e in ih.segments():
        if out and s - out[-1][1] < gap:
            out[-1][1] = e
        else:
            out.append([s, e])
    return [(s, e) for s, e in out]
