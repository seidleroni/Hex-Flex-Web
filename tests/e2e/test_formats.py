"""micro:bit Universal Hex in the app: board selector in View and Compare.

The Universal Hex is written here by hand (blocks format: 04 / 0A board ID / 00 or 0D data /
0B per 512-byte block), independently of both Hex Flex and the micro:bit library; the
expected images are the bytes this script put in.
"""

from __future__ import annotations

import os
import random
import sys
from pathlib import Path

from playwright.sync_api import Page, expect

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from conftest import SHOTS, open_files, wait_compare, wait_view  # noqa: E402
from gen_corpus import EOF, ela, rec  # noqa: E402

V1, V2 = 0x9901, 0x9903


def image(seed: int, n: int) -> bytes:
    r = random.Random(seed)
    return bytes(r.randrange(256) for _ in range(n))


def universal(parts: list[tuple[int, bytes]]) -> str:
    lines: list[str] = []
    for board, data in parts:
        for blk in range(0, len(data), 512):
            lines.append(ela(blk >> 16))
            lines.append(rec(0x0A, 0, bytes([board >> 8, board & 0xFF, 0xC0, 0xDE])))
            for i in range(blk, min(blk + 512, len(data)), 16):
                lines.append(rec(0x00 if board == V1 else 0x0D, i & 0xFFFF, data[i : i + 16]))
            lines.append(rec(0x0B, 0, b"\xff" * 4))
    lines.append(EOF)
    return "\n".join(lines) + "\n"


def plain(data: bytes) -> str:
    lines = [ela(0)] + [rec(0, i, data[i : i + 16]) for i in range(0, len(data), 16)] + [EOF]
    return "\n".join(lines) + "\n"


V1_IMG = image(1, 0x1000)
V2_IMG = image(2, 0x1800)


def test_universal_hex_board_selector_in_view(app: Page, tmp_path: Path):
    f = tmp_path / "microbit-universal.hex"
    f.write_text(universal([(V1, V1_IMG), (V2, V2_IMG)]))
    open_files(app, f)
    wait_view(app, f.name)
    expect(app.get_by_text("is a micro:bit Universal Hex with 2 images")).to_be_visible()
    rng = app.get_by_test_id("fact-range")
    expect(rng).to_have_attribute("data-end", str(len(V1_IMG)))
    expect(app.get_by_test_id("fact-data")).to_have_attribute("data-bytes", str(len(V1_IMG)))
    boards = app.get_by_test_id("uh-board")
    expect(boards).to_have_count(2)
    expect(boards.nth(0)).to_have_attribute("aria-checked", "true")
    expect(boards.nth(0)).to_contain_text("micro:bit V1")
    app.screenshot(path=str(SHOTS / "universal_hex_view.png"))
    boards.nth(1).click()
    expect(rng).to_have_attribute("data-end", str(len(V2_IMG)))
    expect(app.get_by_test_id("uh-board").nth(1)).to_have_attribute("aria-checked", "true")
    expect(app.get_by_text("is a micro:bit Universal Hex")).to_have_count(0)  # choosing dismisses the notice
    app.screenshot(path=str(SHOTS / "universal_hex_view_v2.png"))
    # No unknown-record-type warnings for the Universal Hex records.
    expect(app.locator("[role=tab]", has_text="Problems").locator(".badge")).to_have_count(0)


def test_universal_hex_board_selector_in_compare(app: Page, tmp_path: Path):
    a = tmp_path / "a-universal.hex"
    b = tmp_path / "b-v1.hex"
    a.write_text(universal([(V1, V1_IMG), (V2, V2_IMG)]))
    b.write_text(plain(V1_IMG))
    os.utime(a, (1_700_000_000, 1_700_000_000))  # older → A
    open_files(app, a, b)
    wait_compare(app)
    expect(app.get_by_text("identical images")).to_be_visible()
    sel = app.get_by_test_id("uh-select-a")
    sel.select_option(str(V2))
    # A is now the larger V2 image: its bytes beyond B's end are "removed" (only in A).
    stats = app.get_by_test_id("cmp-stats")
    expect(stats).to_have_attribute("data-removed", str(len(V2_IMG) - len(V1_IMG)))
    expect(stats).to_have_attribute("data-added", "0")
    expect(stats).to_have_attribute("data-modified", str(sum(x != y for x, y in zip(V1_IMG, V2_IMG))))
    expect(app.get_by_test_id("arch-note")).to_have_attribute("data-arch", "generic")
    expect(app.get_by_text("is a micro:bit Universal Hex")).to_have_count(0)
    app.screenshot(path=str(SHOTS / "universal_hex_compare.png"))
