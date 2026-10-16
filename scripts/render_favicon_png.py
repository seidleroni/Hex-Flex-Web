"""Render wwwroot/icon.svg to favicon.png at 64x64 for browser fallback."""
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SVG = ROOT / "blazor" / "HexFlex.Blazor" / "wwwroot" / "icon.svg"
PNG = ROOT / "blazor" / "HexFlex.Blazor" / "wwwroot" / "favicon.png"

HTML = f"""<!doctype html><html><body style="margin:0;padding:0;background:transparent">
<div style="width:64px;height:64px;display:flex;align-items:center;justify-content:center">
{SVG.read_text()}
</div>
</body></html>"""

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    ctx = browser.new_context(viewport={"width": 64, "height": 64})
    page = ctx.new_page()
    page.set_content(HTML)
    page.wait_for_timeout(100)
    png = page.locator("div").screenshot(omit_background=True, type="png")
    PNG.write_bytes(png)
    browser.close()
print(f"wrote {PNG} ({PNG.stat().st_size} bytes)")
