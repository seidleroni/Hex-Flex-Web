"""Malformed input: precise errors, lenient retry, problems panel, foreign files."""

from __future__ import annotations

import json

import pytest
from playwright.sync_api import Page, expect

from conftest import CORPUS, SHOTS, open_files, wait_view

MANIFEST = {e["file"]: e["expect"] for e in json.loads((CORPUS / "manifest.json").read_text())} if (CORPUS / "manifest.json").exists() else {}

FATAL = [f for f, e in MANIFEST.items() if "fatal" in e]


@pytest.mark.parametrize("rel", FATAL)
def test_fatal_files_show_line_and_column(app: Page, rel: str):
    exp = MANIFEST[rel]
    open_files(app, CORPUS / rel)
    card = app.get_by_role("alert")
    expect(card).to_contain_text("could not be opened")
    if exp.get("line"):
        expect(card.locator(".meta")).to_contain_text(f"line {exp['line']}")
    if exp.get("column"):
        expect(card.locator(".meta")).to_contain_text(f"column {exp['column']}")
    if exp["fatal"] in ("binary", "not-hex"):
        expect(card.get_by_role("button", name="Open anyway (lenient)")).to_have_count(0)
    else:
        expect(card.locator("mark")).to_have_count(1)  # the bad field is highlighted in the source line


def test_lenient_retry_opens_and_lists_problems(app: Page):
    open_files(app, CORPUS / "invalid" / "bad_checksum.hex")
    app.screenshot(path=str(SHOTS / "error_bad_checksum.png"))
    app.get_by_role("button", name="Open anyway (lenient)").click()
    wait_view(app, "bad_checksum.hex")
    expect(app.locator(".chip.err")).to_have_text("1 error")
    # Problems tab is selected automatically and shows the source line
    expect(app.locator(".panel li.error")).to_contain_text("Checksum")
    expect(app.locator(".panel li.error .loc")).to_contain_text("L6")
    expect(app.get_by_test_id("toast").first).to_contain_text("leniently")
    app.screenshot(path=str(SHOTS / "lenient_problems.png"))


@pytest.mark.parametrize("rel", [f for f, e in MANIFEST.items() if f.startswith("warn/") and e.get("size")])
def test_warning_files_open_with_problems(app: Page, rel: str):
    exp = MANIFEST[rel]
    open_files(app, CORPUS / rel)
    wait_view(app, rel.split("/")[1])
    expect(app.get_by_test_id("fact-data")).to_have_attribute("data-bytes", str(exp["size"]), timeout=5000) if app.get_by_test_id(
        "fact-data"
    ).count() else None
    expect(app.get_by_role("tab", name="Problems")).to_have_attribute("aria-selected", "true")
    for code in exp.get("codes", []):
        assert app.locator(".panel li").count() >= 1, code


def test_empty_file_message(app: Page):
    open_files(app, CORPUS / "warn" / "empty.hex")
    expect(app.locator(".panel li")).to_contain_text("The file is empty")


def test_foreign_file_identified(app: Page):
    open_files(app, CORPUS / "invalid" / "elf.elf")
    expect(app.get_by_role("alert")).to_contain_text("ELF executable")
    app.get_by_role("button", name="OK").click()
    expect(app.get_by_role("heading", name="See inside your firmware.")).to_be_visible()
