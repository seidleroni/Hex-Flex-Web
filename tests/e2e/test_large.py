"""Large files: a 120 MB STM32Cube demo image (≈ 40 MiB of data)."""

from __future__ import annotations

import json
import subprocess
import time

import pytest
from playwright.sync_api import Page, expect

from conftest import ROOT, SHOTS, STM32_BIG, expect_cursor, open_files, wait_view

pytestmark = [pytest.mark.real, pytest.mark.slow]


@pytest.fixture(scope="module")
def big_facts():
    if not STM32_BIG.exists():
        pytest.skip("STM32Cube demo image not present")
    # The CLI's runs for this file were cross-validated against srec_info and objcopy.
    out = subprocess.run(["node", str(ROOT / "dist-cli" / "hexflex.mjs"), "info", "--json", str(STM32_BIG)], capture_output=True, text=True, check=True)
    return json.loads(out.stdout)


def test_open_scroll_and_jump_in_120mb_file(app: Page, big_facts):
    t0 = time.perf_counter()
    open_files(app, STM32_BIG)
    wait_view(app, STM32_BIG.name)
    elapsed = time.perf_counter() - t0
    assert elapsed < 8, f"opening took {elapsed:.1f} s"
    # This "FULL" demo is several HEX files concatenated: the app says so and offers to include them.
    expect(app.get_by_test_id("toast").filter(has_text="continues after its end-of-file record")).to_be_visible()
    app.get_by_role("tab", name="File").click()
    expect(app.get_by_test_id("fact-data")).to_have_attribute("data-bytes", str(big_facts["defined_bytes"]))
    expect(app.get_by_test_id("fact-range")).to_have_attribute("data-start", str(big_facts["min_address"]))
    grid = app.locator(".hg")
    grid.press("Control+End")
    last_row = (big_facts["max_address"] // 16) * 16
    expect_cursor(app, last_row + 15)
    grid.press("Control+Home")
    expect_cursor(app, big_facts["min_address"])
    # Jump into the middle and read a byte back through the status bar
    mid = big_facts["runs"][len(big_facts["runs"]) // 2]["start"] + 1234
    app.locator("#goto").fill(f"0x{mid:08X}")
    app.locator("#goto").press("Enter")
    expect_cursor(app, mid)
    app.screenshot(path=str(SHOTS / "large_120mb.png"))


def test_include_concatenated_images(app: Page):
    if not STM32_BIG.exists():
        pytest.skip("STM32Cube demo image not present")
    out = subprocess.run(["node", str(ROOT / "dist-cli" / "hexflex.mjs"), "info", "--json", "--all", str(STM32_BIG)], capture_output=True, text=True, check=True)
    full = json.loads(out.stdout)
    open_files(app, STM32_BIG)
    wait_view(app, STM32_BIG.name)
    app.get_by_test_id("toast").filter(has_text="continues after").get_by_role("button", name="Include them").click()
    expect(app.get_by_test_id("toast").filter(has_text="concatenated images")).to_be_visible(timeout=30_000)
    app.get_by_role("tab", name="File").click()
    expect(app.get_by_test_id("fact-data")).to_have_attribute("data-bytes", str(full["defined_bytes"]))
    expect(app.get_by_test_id("fact-layout")).to_have_attribute("data-blocks", str(len(full["blocks"])))
