"""View mode: facts, bytes, navigation, selection, search — checked against intelhex."""

from __future__ import annotations

import random
import re

import pytest
from playwright.sync_api import Page, expect

from conftest import CORPUS, SHOTS, cursor, cursor_value, expect_cursor, goto, open_files, real, truth, truth_blocks, wait_view

pytestmark = pytest.mark.real


@pytest.fixture
def real_build(app: Page):
    path = real("build_b")
    open_files(app, path)
    wait_view(app, path.name)
    return app, path


def test_file_facts_match_intelhex(real_build):
    page, path = real_build
    ih = truth(path)
    data = page.get_by_test_id("fact-data")
    expect(data).to_have_attribute("data-bytes", str(len(ih)))
    rng = page.get_by_test_id("fact-range")
    expect(rng).to_have_attribute("data-start", str(ih.minaddr()))
    expect(rng).to_have_attribute("data-end", str(ih.maxaddr() + 1))
    blocks = truth_blocks(ih)
    expect(page.get_by_test_id("fact-layout")).to_have_attribute("data-blocks", str(len(blocks)))
    expect(page.get_by_test_id("fact-layout")).to_have_attribute("data-runs", str(len(ih.segments())))
    expect(page.get_by_test_id("fact-start")).to_contain_text(f"0x{ih.start_addr['EIP']:08X}")
    # Image CRC-32 = zlib CRC of all defined bytes in address order
    import zlib

    crc = 0
    for s, e in ih.segments():
        crc = zlib.crc32(ih.tobinstr(start=s, end=e - 1), crc)
    expect(page.get_by_test_id("crc32")).to_have_text(f"{crc:08X}")
    import hashlib

    sha = hashlib.sha256(path.read_bytes()).hexdigest()
    expect(page.get_by_test_id("sha256")).to_have_text(f"{sha[:16]}…{sha[-8:]}")
    page.screenshot(path=str(SHOTS / "view_v142.png"))


def test_bytes_at_random_addresses_match_intelhex(real_build):
    page, path = real_build
    ih = truth(path)
    rnd = random.Random(142)
    segs = ih.segments()
    addrs = [s for s, _ in segs] + [e - 1 for _, e in segs] + [rnd.randrange(s, e) for s, e in segs for _ in range(6)]
    for a in addrs:
        goto(page, f"0x{a:08X}")
        expect_cursor(page, a)
        assert cursor_value(page) == ih[a], f"byte at 0x{a:08X}"
        # The grid shows the same value in the cursor cell
        cell = page.locator(".hg-hex i.cur")
        expect(cell).to_have_text(f"{ih[a]:02X}")


def test_goto_syntaxes_and_relative(real_build):
    page, _ = real_build
    goto(page, "0x08000100")
    expect_cursor(page, 0x08000100)
    goto(page, "8000200h")
    expect_cursor(page, 0x08000200)
    goto(page, "0800_0300")
    expect_cursor(page, 0x08000300)
    goto(page, "+0x10")
    expect_cursor(page, 0x08000310)
    goto(page, "-#16")
    expect_cursor(page, 0x08000300)
    goto(page, "0x08000000+0x40")
    expect_cursor(page, 0x08000040)


def test_goto_into_a_hole_and_outside_explains(real_build):
    page, _ = real_build
    goto(page, "0x08050000")  # between the bootloader and the application blocks
    expect(page.get_by_test_id("toast").last).to_contain_text("not defined")
    goto(page, "0x20000000")
    expect(page.get_by_test_id("toast").last).to_contain_text("outside the file")
    goto(page, "nonsense!")
    expect(page.get_by_test_id("toast").last).to_contain_text("is not an address")


def test_keyboard_navigation(real_build):
    page, path = real_build
    ih = truth(path)
    goto(page, "0x08000010")
    grid = page.locator(".hg")
    grid.press("ArrowRight")
    expect_cursor(page, 0x08000011)
    grid.press("ArrowDown")
    expect_cursor(page, 0x08000021)
    grid.press("ArrowLeft")
    grid.press("ArrowUp")
    expect_cursor(page, 0x08000010)
    grid.press("End")
    expect_cursor(page, 0x0800001F)
    grid.press("Home")
    expect_cursor(page, 0x08000010)
    grid.press("Control+End")
    last_row = (ih.maxaddr() // 16) * 16
    expect_cursor(page, last_row + 15)
    grid.press("Control+Home")
    expect_cursor(page, ih.minaddr())
    before = cursor(page)
    grid.press("PageDown")
    assert cursor(page) > before + 16 * 10


def test_keyboard_crosses_gap_rows(real_build):
    """Arrow-down at the end of a block lands on the first row of the next block, skipping the gap row."""
    page, path = real_build
    ih = truth(path)
    (s0, e0), (s1, _) = truth_blocks(ih)[:2]
    last_row = ((e0 - 1) // 16) * 16
    goto(page, f"0x{last_row:08X}")
    page.locator(".hg").press("ArrowDown")
    expect_cursor(page, (s1 // 16) * 16)


def test_shift_selection_and_checksums(real_build):
    page, path = real_build
    ih = truth(path)
    goto(page, "0x08000000")
    grid = page.locator(".hg")
    for _ in range(3):
        grid.press("Shift+ArrowDown")
    grid.press("Shift+End")
    expect(page.get_by_test_id("status")).to_have_attribute("data-sel", f"{0x08000000}-{0x0800003F}")
    import zlib

    data = ih.tobinstr(start=0x08000000, end=0x0800003F)
    expect(page.get_by_test_id("sum-crc32")).to_contain_text(f"{zlib.crc32(data):08X}")
    expect(page.get_by_test_id("sum-sum8")).to_contain_text(f"{sum(data) & 0xFF:02X}")


def test_copy_selection_to_clipboard(real_build, context, browser_name):
    page, path = real_build
    if browser_name == "chromium":
        context.grant_permissions(["clipboard-read", "clipboard-write"])
    ih = truth(path)
    goto(page, "0x08000040")
    grid = page.locator(".hg")
    for _ in range(7):
        grid.press("Shift+ArrowRight")
    grid.press("Control+c")
    expect(page.get_by_test_id("toast").last).to_contain_text("Copied 8 bytes")
    if browser_name != "chromium":
        return  # Playwright cannot grant clipboard-read outside Chromium
    text = page.evaluate("navigator.clipboard.readText()")
    assert text == " ".join(f"{ih[a]:02X}" for a in range(0x08000040, 0x08000048))


def test_mouse_click_and_shift_click_select(real_build):
    page, _ = real_build
    goto(page, "0x08000000")
    rows = page.locator(".hg-row:not(.is-gap)")
    rows.nth(1).locator(".hg-hex i").nth(2).click()
    a = cursor(page)
    rows.nth(3).locator(".hg-hex i").nth(5).click(modifiers=["Shift"])
    b = cursor(page)
    assert b - a == 2 * 16 + 3
    expect(page.get_by_test_id("status")).to_have_attribute("data-sel", f"{a}-{b}")


def test_hex_search_matches_python(real_build):
    page, path = real_build
    ih = truth(path)
    blob = b"".join(ih.tobinstr(start=s, end=e - 1) for s, e in ih.segments())  # no match spans holes here
    needle = bytes.fromhex("31D10008")
    expected = blob.count(needle)  # non-overlapping count == overlapping for this non-self-overlapping needle
    page.keyboard.press("Control+f")
    box = page.locator("#search-input")
    box.fill("31 D1 00 08")
    box.press("Enter")
    expect(page.locator(".panel .nav")).to_contain_text(f"{expected:,} matches")
    # F3 steps through matches in address order
    first = cursor(page)
    page.locator(".hg").press("F3")
    assert cursor(page) > first


def test_text_search_and_strings_panel(app: Page):
    app.get_by_role("button", name="hexflex_demo_v1.0.0.hex", exact=True).click()
    wait_view(app, "hexflex_demo_v1.0.0.hex")
    app.keyboard.press("Control+f")
    app.locator("#search-input").fill("sensor timeout")
    app.locator("#search-input").press("Enter")
    expect(app.locator(".panel .nav")).to_contain_text("1 matches")
    app.get_by_role("tab", name="Strings").click()
    app.locator(".panel input[aria-label='Filter strings']").fill("demo application")
    expect(app.locator(".panel .t", has_text="HexFlex demo application v1.0.0")).to_be_visible()
    app.locator(".panel input[aria-label='Filter strings']").fill("PID")
    expect(app.locator(".panel .t")).to_have_count(1)
    app.locator(".panel .t").first.click()
    expect(app.get_by_test_id("status")).not_to_have_attribute("data-sel", "")


def test_blocks_panel_lists_intelhex_blocks(real_build):
    page, path = real_build
    blocks = truth_blocks(truth(path))
    page.get_by_role("tab", name="Blocks").click()
    items = page.locator(".panel .blk:not(.small) .rng")
    expect(items).to_have_count(len(blocks))
    for i, (s, e) in enumerate(blocks):
        expect(items.nth(i)).to_have_text(f"0x{s:08X} – 0x{e - 1:08X}")
    items.nth(1).click()
    expect_cursor(page, blocks[1][0])


def test_vector_table_detected(real_build):
    page, path = real_build
    ih = truth(path)
    page.get_by_role("tab", name="Blocks").click()
    vt = page.get_by_test_id("vector-table").first
    sp = ih[0x08000000] | ih[0x08000001] << 8 | ih[0x08000002] << 16 | ih[0x08000003] << 24
    reset = ih[0x08000004] | ih[0x08000005] << 8 | ih[0x08000006] << 16 | ih[0x08000007] << 24
    expect(vt).to_contain_text(f"SP {sp:08X}")
    expect(vt).to_contain_text(f"Reset {reset:08X}")
    vt.get_by_role("button").click()
    expect_cursor(page, reset & ~1)


def test_minimap_and_ribbon_navigate(real_build):
    page, _ = real_build
    goto(page, "0x08000000")
    before = cursor(page)
    mm = page.locator(".mm canvas")
    box = mm.bounding_box()
    page.mouse.click(box["x"] + box["width"] / 2, box["y"] + box["height"] * 0.9)
    # Scrolling does not move the cursor, but the top visible row must change.
    top_row = "() => Math.min(...[...document.querySelectorAll('.hg-row:not(.is-gap)')].filter(r => r.style.display !== 'none').map(r => parseInt(r.querySelector('.hg-addr').textContent, 16)))"
    page.wait_for_function(f"({top_row})() > 0x08100000")
    assert cursor(page) == before
    rib = page.locator(".ribbon canvas")
    rb = rib.bounding_box()
    page.mouse.click(rb["x"] + 5, rb["y"] + rb["height"] / 2)
    page.wait_for_function(f"({top_row})() < 0x08010000")


def test_gap_row_describes_hole(real_build):
    page, path = real_build
    ih = truth(path)
    (s0, e0), (s1, _) = truth_blocks(ih)[:2]
    goto(page, f"0x{e0 - 1:08X}")
    gap = page.locator(".hg-row.is-gap .hg-gap").first
    expect(gap).to_contain_text(f"0x{e0:08X} – 0x{s1 - 1:08X}")


def test_entropy_toggle_and_theme_persist(real_build):
    page, _ = real_build
    page.get_by_role("button", name="Entropy").click()
    page.get_by_role("button", name="Toggle theme").click()
    page.reload()
    assert page.evaluate("localStorage.getItem('hexflex.colorMode')") == "entropy"
    assert page.evaluate("document.documentElement.dataset.theme") == "light"


def test_s_record_file(app: Page):
    open_files(app, CORPUS / "valid" / "s37.srec")
    wait_view(app, "s37.srec")
    expect(app.locator(".chip", has_text="S-record")).to_be_visible()
    expect(app.get_by_test_id("fact-data")).to_have_attribute("data-bytes", "1024")
    expect(app.get_by_test_id("fact-start")).to_contain_text("0x08000101")


def test_deep_link_restores_position(app: Page, base_url: str):
    path = real("build_b")
    app.goto(base_url + "#a=800012F&s=8000120-800012F")
    open_files(app, path)
    wait_view(app, path.name)
    expect_cursor(app, 0x0800012F)
    expect(app.get_by_test_id("status")).to_have_attribute("data-sel", f"{0x08000120}-{0x0800012F}")
    goto(app, "0x08000200")
    expect(app).to_have_url(re.compile(r"#a=8000200"))


def test_arrow_keys_stop_at_the_ends(app: Page):
    open_files(app, CORPUS / "valid" / "i8hex.hex")  # 0x0100–0x01FF
    wait_view(app, "i8hex.hex")
    grid = app.locator(".hg")
    goto(app, "0x0100")
    grid.press("ArrowLeft")
    expect_cursor(app, 0x0100)
    grid.press("Control+End")
    expect_cursor(app, 0x01FF)
    grid.press("ArrowRight")
    expect_cursor(app, 0x01FF)


def test_arrow_right_hops_over_a_gap_row(app: Page):
    open_files(app, CORPUS / "valid" / "stm32_crlf.hex")  # blocks at 0x08000000 and 0x08080000
    wait_view(app, "stm32_crlf.hex")
    grid = app.locator(".hg")
    goto(app, "0x08000F9F")  # last byte of the first block (4000 bytes)
    grid.press("ArrowRight")
    expect_cursor(app, 0x08080000)
    grid.press("ArrowLeft")
    expect_cursor(app, 0x08000F9F)


def test_flash_map_in_blocks_panel(real_build):
    page, path = real_build
    ih = truth(path)
    from test_compare import F7_SECTORS

    used = [i for i, (s, e) in enumerate(F7_SECTORS) if any(max(s, rs) < min(e, re_) for rs, re_ in ih.segments())]
    page.get_by_role("tab", name="Blocks").click()
    page.locator(".flash select").select_option("stm32f76x-2m-single")
    expect(page.get_by_test_id("flash-summary")).to_contain_text(f"{len(used)} of 12 sectors hold data")
    page.locator(".flash .cell").nth(5).click()
    expect_cursor(page, F7_SECTORS[5][0])  # clicking a sector jumps to its start (a hole in real_build)
