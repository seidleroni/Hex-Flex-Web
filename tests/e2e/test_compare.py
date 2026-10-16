"""Compare mode — statistics and navigation checked against a naive Python diff of intelhex images."""

from __future__ import annotations

import pytest
from playwright.sync_api import Page, expect

from conftest import CORPUS, SHOTS, cursor, open_files, real, truth, wait_compare


def naive_diff(pa, pb, pad=None):
    a = truth(pa).todict()
    b = truth(pb).todict()
    a.pop("start_addr", None)
    b.pop("start_addr", None)
    mod = add = rem = same = 0
    for k in a.keys() | b.keys():
        if k in a and k in b:
            if a[k] == b[k]:
                same += 1
            else:
                mod += 1
        elif k in a:
            if pad is not None and a[k] == pad:
                same += 1
            else:
                rem += 1
        else:
            if pad is not None and b[k] == pad:
                same += 1
            else:
                add += 1
    return dict(modified=mod, added=add, removed=rem, same=same)


def stats(page: Page) -> dict[str, int]:
    el = page.get_by_test_id("cmp-stats")
    return {k: int(el.get_attribute(f"data-{k}")) for k in ("modified", "added", "removed", "same", "regions")}


@pytest.mark.real
def test_compare_two_versions_matches_naive_diff(app: Page):
    a, b = real("build_a"), real("build_b")
    open_files(app, a, b)  # two files at once → compare, older one becomes A
    wait_compare(app)
    expect(app.locator(".files .fn").first).to_have_text(a.name)
    s = stats(app)
    exp = naive_diff(a, b)
    assert {k: s[k] for k in exp} == exp
    app.screenshot(path=str(SHOTS / "compare_v141_v142.png"))


@pytest.mark.real
def test_region_navigation_with_keyboard(app: Page):
    a, b = real("build_a"), real("build_b")
    open_files(app, a, b)
    wait_compare(app)
    grid = app.locator(".hg")
    # Lands on region 1 automatically; N moves forward, Shift+N back.
    first = cursor(app)
    grid.press("n")
    second = cursor(app)
    assert second > first
    grid.press("n")
    assert cursor(app) > second
    grid.press("Shift+N")
    assert cursor(app) == second
    expect(app.locator(".lens .section-title")).to_contain_text("Change 2 of")
    # The region list highlights the current region
    expect(app.locator(".rl li button.cur")).to_have_count(1)
    # Showing everything numbers the lens over all regions
    app.locator(".quick").click()
    expect(app.locator(".lens .section-title")).to_contain_text("Region ")


@pytest.mark.real
def test_metadata_only_difference_is_called_out(app: Page):
    a, b = real("meta_a"), real("meta_b")
    open_files(app, a, b)
    wait_compare(app)
    s = stats(app)
    assert s["modified"] == naive_diff(a, b)["modified"]
    meta = app.locator(".metabtn")
    expect(meta).to_contain_text("start address")
    meta.click()
    row = app.locator(".meta tr.diff", has_text="Start address")
    expect(row).to_contain_text(f"0x{truth(a).start_addr['EIP']:08X}")
    expect(row).to_contain_text("none")


@pytest.mark.real
def test_identical_files(app: Page):
    a = real("same_a")
    b = real("same_b")  # same image (identical runs)
    open_files(app, a, b)
    wait_compare(app)
    exp = naive_diff(a, b)
    if exp["modified"] + exp["added"] + exp["removed"] == 0:
        expect(app.get_by_text("identical images")).to_be_visible()
        expect(app.get_by_text("The images are identical.")).to_be_visible()
    else:
        assert stats(app)["modified"] == exp["modified"]


def test_pad_mode_changes_classification(app: Page):
    unpadded = CORPUS / "valid" / "stm32_crlf.hex"
    padded = CORPUS / "valid" / "padded_islands.hex"
    app.get_by_role("button", name="Compare", exact=True).click()
    app.locator("[data-drop-slot=a] input[type=file]").set_input_files(str(unpadded))
    app.locator("[data-drop-slot=b] input[type=file]").set_input_files(str(padded))
    wait_compare(app)
    strict = stats(app)
    assert strict == {**naive_diff(unpadded, padded), "regions": strict["regions"]}
    app.get_by_label("missing = FF").check()
    expect(app.get_by_test_id("cmp-stats")).not_to_have_attribute("data-added", str(strict["added"]))
    padded_stats = stats(app)
    assert padded_stats == {**naive_diff(unpadded, padded, pad=0xFF), "regions": padded_stats["regions"]}


def test_demo_compare_explains_shift(app: Page):
    app.get_by_role("button", name="hexflex_demo_v1.0.0.hex ↔ hexflex_demo_v1.1.0.hex").click()
    wait_compare(app)
    # The demo's inserted function shifts everything after 0x08029400 by +64.
    app.locator("#goto").fill("0x08029800")
    app.locator("#goto").press("Enter")
    expect(app.get_by_test_id("explain")).to_have_attribute("data-kind", "shift")
    expect(app.get_by_test_id("explain")).to_contain_text("+64")
    app.screenshot(path=str(SHOTS / "compare_demo.png"))


def test_swap_and_replace(app: Page):
    app.get_by_role("button", name="hexflex_demo_v1.0.0.hex ↔ hexflex_demo_v1.1.0.hex").click()
    wait_compare(app)
    before = stats(app)
    app.get_by_role("button", name="Swap A and B").first.click()
    expect(app.get_by_test_id("cmp-stats")).to_have_attribute("data-added", str(before["removed"]))
    expect(app.get_by_test_id("cmp-stats")).to_have_attribute("data-removed", str(before["added"]))


def test_compare_setup_with_one_slot_filled(app: Page):
    app.get_by_role("button", name="Compare", exact=True).click()
    app.locator("[data-drop-slot=a] input[type=file]").set_input_files(str(CORPUS / "valid" / "i8hex.hex"))
    expect(app.locator("[data-drop-slot=a] .dname")).to_have_text("i8hex.hex")
    expect(app.locator("[data-drop-slot=b]")).to_contain_text("Choose file B")
    app.screenshot(path=str(SHOTS / "compare_setup_half.png"))


def _cli_classes(a, b):
    """Region classes from the hexflex CLI (same core) — used to check the UI is consistent with it."""
    import json
    import subprocess

    from conftest import ROOT

    out = subprocess.run(["node", str(ROOT / "dist-cli" / "hexflex.mjs"), "diff", str(a), str(b), "--json"], capture_output=True, text=True, check=True)
    return json.loads(out.stdout)


@pytest.mark.real
def test_noise_filter_and_navigation_visit_only_real_edits(app: Page):
    a, b = real("build_a"), real("build_b")
    ref = _cli_classes(a, b)
    edits = [r for r in ref["regions"] if r["cls"] in ("edit", "text", "added", "removed")]
    open_files(app, a, b)
    wait_compare(app)
    expect(app.locator(".stats .real")).to_have_text(f"{len(edits)} real")
    # With noise present, Compare opens filtered to the real changes.
    expect(app.locator(".rl .head .n")).to_have_text(f"{len(edits)} / {len(ref['regions'])}")
    expect(app.locator(".quick")).to_have_text("Show all regions")
    grid = app.locator(".hg")
    seen = []
    for _ in range(len(edits)):
        grid.press("n")
        seen.append(cursor(app))
    starts = sorted(r["start"] for r in edits)
    # N lands on the end of each visible region in turn (selection head) — map back to region starts
    hits = sorted({next(r["start"] for r in edits if r["start"] <= c < r["end"]) for c in seen})
    assert hits == starts
    app.screenshot(path=str(SHOTS / "compare_real_edits.png"))


@pytest.mark.real
def test_fixup_lens_explains_relinked_branch(app: Page):
    a, b = real("build_a"), real("build_b")
    ref = _cli_classes(a, b)
    br = next(r for r in ref["regions"] if r["cls"] == "fixup" and r.get("branch"))
    open_files(app, a, b)
    wait_compare(app)
    app.locator("#goto").fill(f"0x{br['start']:08X}")
    app.locator("#goto").press("Enter")
    lens = app.get_by_test_id("explain")
    expect(lens).to_have_attribute("data-kind", "fixup")
    expect(lens).to_contain_text(br["branch"]["kind"].upper())
    expect(lens).to_contain_text(f"0x{br['branch']['targetB']:08X}")


# STM32F76x/77x single-bank sector table (RM0410), written independently of src/core/flash.ts
F7_SECTORS = []
_a = 0x0800_0000
for _size in [32 * 1024] * 4 + [128 * 1024] + [256 * 1024] * 7:
    F7_SECTORS.append((_a, _a + _size))
    _a += _size


@pytest.mark.real
def test_flash_map_counts_sectors_to_reprogram(app: Page):
    a, b = real("pair2_a"), real("pair2_b")
    da = truth(a).todict()
    db = truth(b).todict()
    da.pop("start_addr", None)
    db.pop("start_addr", None)
    changed = {k for k in da.keys() | db.keys() if da.get(k) != db.get(k)}
    hit = [i for i, (s, e) in enumerate(F7_SECTORS) if any(s <= k < e for k in changed)]
    open_files(app, a, b)
    wait_compare(app)
    app.locator(".flash select").select_option("stm32f76x-2m-single")
    expect(app.get_by_test_id("flash-summary")).to_contain_text(f"{len(hit)} of 12 sectors change")
    expect(app.locator(".flash .cell.changed")).to_have_count(len(hit))
    app.screenshot(path=str(SHOTS / "compare_flash.png"))


@pytest.mark.real
def test_report_and_csv_downloads(app: Page):
    a, b = real("build_a"), real("build_b")
    ref = _cli_classes(a, b)
    open_files(app, a, b)
    wait_compare(app)
    with app.expect_download() as dl:
        app.get_by_role("button", name="CSV").click()
    csv_text = dl.value.path().read_text(encoding="utf-8")
    rows = csv_text.strip().splitlines()
    assert rows[0].startswith("index,start,end")
    assert len(rows) - 1 == len(ref["regions"])
    with app.expect_download() as dl:
        app.get_by_role("button", name="Report").click()
    md = dl.value.path().read_text(encoding="utf-8")
    real_edits = [r for r in ref["regions"] if r["cls"] in ("edit", "text", "added", "removed")]
    assert "# Hex Flex comparison" in md
    assert f"| {len(real_edits)} |" in md
    for r in real_edits:
        assert f"0x{r['start']:08X}" in md


def test_compare_screen_accessibility(app: Page):
    from axe_playwright_python.sync_playwright import Axe

    app.get_by_role("button", name="hexflex_demo_v1.0.0.hex ↔ hexflex_demo_v1.1.0.hex").click()
    wait_compare(app)
    res = Axe().run(app, context={"exclude": [[".hg i.f"], [".hg i.u"]]})
    serious = [v for v in res.response["violations"] if v["impact"] in ("serious", "critical")]
    assert not serious, [(v["id"], v["help"], [n["target"] for n in v["nodes"][:3]]) for v in serious]
