"""Shell UX: palette, help, paste, drag-drop, mobile layout, offline, accessibility."""

from __future__ import annotations

import base64

import pytest
from playwright.sync_api import Page, expect

from conftest import CORPUS, SHOTS, expect_cursor, open_files, wait_compare, wait_view


def test_command_palette_goto_and_commands(app: Page):
    app.get_by_role("button", name="hexflex_demo_v1.0.0.hex", exact=True).click()
    wait_view(app, "hexflex_demo_v1.0.0.hex")
    app.keyboard.press("Control+k")
    pal = app.get_by_role("dialog", name="Command palette")
    expect(pal).to_be_visible()
    app.keyboard.type("0x08020010")
    expect(pal.locator("li button.on")).to_contain_text("Go to 0x08020010")
    app.keyboard.press("Enter")
    expect(pal).to_be_hidden()
    expect_cursor(app, 0x08020010)
    app.keyboard.press("Control+k")
    app.keyboard.type("strings")
    app.keyboard.press("Enter")
    expect(app.get_by_role("tab", name="Strings")).to_have_attribute("aria-selected", "true")


def test_help_overlay(app: Page):
    app.keyboard.press("?")
    expect(app.get_by_role("dialog", name="Keyboard shortcuts")).to_be_visible()
    app.screenshot(path=str(SHOTS / "help.png"))
    app.keyboard.press("Escape")
    expect(app.get_by_role("dialog", name="Keyboard shortcuts")).to_be_hidden()


def test_paste_hex_text_opens_it(app: Page, browser_name):
    if browser_name == "firefox":
        pytest.skip("Firefox ignores clipboardData on synthetic ClipboardEvents")
    text = (CORPUS / "valid" / "i8hex.hex").read_text()
    app.evaluate(
        """t => { const dt = new DataTransfer(); dt.setData('text/plain', t);
                 document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true })); }""",
        text,
    )
    wait_view(app, "pasted.hex")
    expect(app.get_by_test_id("fact-data")).to_have_attribute("data-bytes", "256")


def _drop(page: Page, files: list[tuple[str, bytes]], selector: str = "body") -> None:
    page.evaluate(
        """([sel, files]) => {
            const dt = new DataTransfer();
            for (const [name, b64] of files) {
              const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
              dt.items.add(new File([bin], name, { lastModified: Date.now() + dt.items.length }));
            }
            const el = document.querySelector(sel);
            for (const t of ['dragenter', 'dragover', 'drop']) el.dispatchEvent(new DragEvent(t, { dataTransfer: dt, bubbles: true, cancelable: true }));
        }""",
        [selector, [(n, base64.b64encode(b).decode()) for n, b in files]],
    )


def test_drag_and_drop_one_file_views_two_files_compare(app: Page):
    one = (CORPUS / "valid" / "i8hex.hex").read_bytes()
    _drop(app, [("dropped.hex", one)])
    wait_view(app, "dropped.hex")
    two = (CORPUS / "valid" / "recsize_16.hex").read_bytes()
    three = (CORPUS / "valid" / "recsize_255.hex").read_bytes()
    _drop(app, [("first.hex", two), ("second.hex", three)])
    wait_compare(app)
    expect(app.get_by_text("identical images")).to_be_visible()  # same image, different record sizes


def test_mode_switch_hands_file_over(app: Page):
    open_files(app, CORPUS / "valid" / "i8hex.hex")
    wait_view(app, "i8hex.hex")
    app.get_by_role("button", name="Compare", exact=True).click()
    expect(app.locator("[data-drop-slot=a] .dname")).to_have_text("i8hex.hex")
    app.get_by_role("button", name="View", exact=True).click()
    wait_view(app, "i8hex.hex")


@pytest.mark.parametrize("size", [(390, 844), (820, 1180), (1280, 800)])
def test_responsive_layouts_have_no_horizontal_page_scroll(page: Page, base_url: str, size):
    page.set_viewport_size({"width": size[0], "height": size[1]})
    page.goto(base_url)
    page.screenshot(path=str(SHOTS / f"landing_{size[0]}.png"))
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")
    page.get_by_role("button", name="hexflex_demo_v1.0.0.hex", exact=True).click()
    wait_view(page, "hexflex_demo_v1.0.0.hex")
    page.screenshot(path=str(SHOTS / f"view_{size[0]}.png"))
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")


def test_works_offline_after_first_visit(page: Page, context, base_url: str):
    page.goto(base_url)
    page.evaluate("navigator.serviceWorker.ready")
    page.wait_for_function("navigator.serviceWorker.controller !== null || true")
    page.reload()
    page.evaluate("navigator.serviceWorker.ready")
    context.set_offline(True)
    page.reload()
    expect(page.get_by_role("heading", name="no file loaded")).to_be_visible()
    page.get_by_role("button", name="hexflex_demo_v1.0.0.hex", exact=True).click()
    wait_view(page, "hexflex_demo_v1.0.0.hex")
    context.set_offline(False)


def test_no_network_requests_when_opening_files(page: Page, base_url: str):
    page.goto(base_url)
    page.wait_for_load_state("networkidle")
    requests: list[str] = []
    page.on("request", lambda r: requests.append(r.url))
    open_files(page, CORPUS / "valid" / "stm32_crlf.hex")
    wait_view(page, "stm32_crlf.hex")
    page.get_by_role("tab", name="Strings").click()
    page.wait_for_timeout(300)
    assert [u for u in requests if not u.startswith("blob:") and not u.startswith("data:")] == []


def test_accessibility_landing_and_view(app: Page):
    from axe_playwright_python.sync_playwright import Axe

    axe = Axe()
    # Excluded on purpose (documented in docs/v2/TESTING.md): the landing hero hex art is aria-hidden
    # decoration, and erased (0xFF) / undefined cells are deliberately de-emphasised data-viz; turning
    # byte-class colours off renders every cell at full contrast.
    ctx = {"exclude": [[".art"], [".hg i.f"], [".hg i.u"]]}
    res = axe.run(app, context=ctx)
    serious = [v for v in res.response["violations"] if v["impact"] in ("serious", "critical")]
    assert not serious, [(v["id"], v["help"], len(v["nodes"])) for v in serious]
    app.get_by_role("button", name="hexflex_demo_v1.0.0.hex", exact=True).click()
    wait_view(app, "hexflex_demo_v1.0.0.hex")
    res = axe.run(app, context=ctx)
    serious = [v for v in res.response["violations"] if v["impact"] in ("serious", "critical")]
    assert not serious, [(v["id"], v["help"], [n["target"] for n in v["nodes"][:3]]) for v in serious]
