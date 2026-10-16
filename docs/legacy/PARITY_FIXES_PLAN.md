# Blazor Parity Fixes — Plan

This plan captures a batch of Blazor-side fixes identified by a feature-parity audit against the React app (`views/`, `components/`). Each item was either a real UX regression or cosmetic drift. Execute them in order. Use red-green: write a failing test first, confirm it fails, implement the fix, confirm it passes.

Branch: `branch/blazor-migration` (current).
Related context: `docs/dev/BLAZOR_MIGRATION_PLAN.md`, `docs/dev/TESTING.md`.

## Preflight

Before starting, make sure both apps build and that the test harness runs. These should all be green at baseline:

```bash
# Build
dotnet build blazor/HexFlex.sln

# Unit tests (xUnit)
dotnet test blazor/HexFlex.sln

# Blazor dev server
dotnet run --project blazor/HexFlex.Blazor --configuration Release
#   → http://localhost:5192

# Playwright suites (server must be running)
PYTHONIOENCODING=utf-8 uv run python test_phase7_regression.py
PYTHONIOENCODING=utf-8 uv run python test_minimap.py
PYTHONIOENCODING=utf-8 uv run python test_e2e_blazor_compare_bytes.py
PYTHONIOENCODING=utf-8 uv run python test_e2e_blazor_phase3.py
PYTHONIOENCODING=utf-8 uv run python test_e2e_blazor_phase4.py
```

Test file conventions: all new tests go in `test_output/` during development; promote to tracked `test_*.py` at the repo root only if the fix warrants a permanent regression. Default port env is `BLAZOR_URL=http://localhost:5192`.

## Fix list (in order)

Each item has: **symptom**, **root cause**, **red-green test**, **fix**. Do them one at a time. Commit after each passes. Run the full phase7 regression after all six.

---

### Fix 1 — Empty-file detection (FUNCTIONAL)

**Symptom.** Uploading a HEX file whose only record is the EOF marker (`:00000001FF`) drops the user on an empty memory view with no data rows, no error message, no indication anything went wrong. React's `useHexFileParser` catches this and reports `"The HEX file is empty or does not contain any data records."`

**Root cause.** `blazor/HexFlex.Blazor/Pages/Home.razor` and `blazor/HexFlex.Blazor/Pages/Compare.razor` call `HexParser.Parse(contentSpan)` and assume the result is non-empty. `SparseMemory.IsEmpty` already exists as a property on the service.

**Red test.**
1. Create `test_files/empty_eof_only.hex` containing exactly `:00000001FF\n`.
2. New script `test_output/test_empty_file.py`:
   - Navigate `/`, upload the file.
   - Assert an `.error-alert` element becomes visible whose text contains "empty".
   - Assert `.memory-view` is NOT rendered.
   - Repeat for `/compare` — upload empty file as File A, assert error; then reset; upload empty as File B, assert error.
3. Run the test. It should fail (no error element appears, MemoryView/ComparisonView renders empty-handed).

**Green fix.**
- `Home.razor`, in `HandleFileSelected` after `Memory = HexParser.Parse(contentSpan);`:
  ```csharp
  if (Memory.IsEmpty)
  {
      Error = "The HEX file is empty or does not contain any data records.";
      Memory = null;
      IsLoading = false;
      return;
  }
  ```
- `Compare.razor`, in `ParseFile` static method after `var memory = HexParser.Parse(contentSpan);`:
  ```csharp
  if (memory.IsEmpty)
      return (null, "The HEX file is empty or does not contain any data records.");
  ```

Re-run the test. Confirm green.

---

### Fix 2 — Persistent diff highlight during Next/Prev (FUNCTIONAL)

**Symptom.** In Compare view, pressing Next Diff highlights the target byte with `.hex-byte-hl` (solid cyan). But a 2-second timer fires and clears the highlight, even if the user is still on that diff. React's highlight persists until another navigation action.

**Root cause.** `blazor/HexFlex.Blazor/wwwroot/js/comparisonHexViewer.js`'s `goToAddress` unconditionally sets a `setTimeout(…, 2000)` that clears `state.highlightAddr` and re-renders. Same function is called for both address-search (where the timed fade is wanted) and diff navigation (where it's not).

**Red test.** `test_output/test_diff_highlight_persist.py`:
1. Upload File A and File B to `/compare`, wait for hex viewer.
2. Click `.diff-nav-btn` (next diff).
3. Assert `.hex-byte-hl` exists.
4. Wait 2500ms.
5. Assert `.hex-byte-hl` STILL exists. (Current behavior: disappears — test fails.)
6. Click next diff again.
7. Assert `.hex-byte-hl` still exists AND its `data-addr` changed (new target highlighted, not two at once).

**Green fix.** Two options; pick the simpler one.

Option A (JS-only — preferred): add a second parameter `persistent` to `hexFlexComparisonHexViewer.goToAddress`:
```js
goToAddress: function (elementId, address, persistent) {
    // ... existing scroll + highlight code ...
    if (targetIndex >= 0) {
        state.highlightAddr = address;
        state.container.scrollTop = targetIndex * C.ROW_HEIGHT;
        renderVisible(state);
        if (state._hlTimer) clearTimeout(state._hlTimer);
        if (!persistent) {
            state._hlTimer = setTimeout(function () {
                state.highlightAddr = -1;
                renderVisible(state);
            }, 2000);
        }
    }
}
```

Then in `ComparisonHexViewer.razor`, expose a `GoToDiff` method:
```csharp
public async Task GoToDiff(long address) =>
    await JS.InvokeVoidAsync("hexFlexComparisonHexViewer.goToAddress", _scrollElementId, (double)address, true);
```

Update `Compare.razor.HandleNextDiff` / `HandlePrevDiff` to call `_compHexViewer.GoToDiff(addr)` instead of `GoToAddress(addr)`.

Also: when user clicks a segment in the panel OR clicks Load New, the persistent highlight should clear. `HandleSegmentClick` already calls `GoToAddress` (non-persistent) which will timeout and clear; verify by test. `ResetA`/`ResetB` already nulls `_comparison` which tears down the viewer.

Re-run. Confirm green.

---

### Fix 3 — Footer sticks to viewport bottom (FUNCTIONAL/LAYOUT)

**Symptom.** On the landing page (no file loaded) and on the Compare landing page, the footer floats up right below the upload zone. React's footer is pinned to the viewport bottom regardless of content height.

**Root cause.** `blazor/HexFlex.Blazor/wwwroot/css/app.css` — the `.app-shell` / `.app-main` flex chain doesn't force main to grow. Inspect the current rules for `.app-shell`, `.app-main`, `.app-footer` and confirm the layout chain.

**Red test.** `test_output/test_footer_position.py`:
1. Navigate to `/`, viewport 1400×900.
2. Wait for `.upload-zone`.
3. Read `document.querySelector('footer, .app-footer').getBoundingClientRect()`.
4. Assert `rect.bottom >= 890` (within 10px of viewport bottom) AND `rect.bottom <= 900`.
5. Repeat for `/compare` landing.
6. Test currently fails because footer is ~520px from top on Blazor landing.

**Green fix.** In `app.css`:
```css
.app-shell {
    display: flex;
    flex-direction: column;
    min-height: 100vh;
}
.app-main {
    flex: 1 0 auto;
    display: flex;
    flex-direction: column;
}
.app-footer {
    flex-shrink: 0;
}
```
(Preserve any existing styles on these selectors — only add/adjust flex + min-height rules.)

Also re-verify that `MemoryView` and `Compare` file-loaded states still fill the viewport correctly (hex viewer should still expand to fit the remaining height). Run phase4 regression — if `MemoryView` grid height regressed, adjust.

Re-run. Confirm green.

---

### Fix 4 — Build number / Git SHA in footer (FUNCTIONAL)

**Symptom.** React footer shows `Build #42 · abc1234` for CI builds (or "Development Build" locally). Blazor footer shows a hardcoded `"Blazor WASM"` with no build info.

**Root cause.** `blazor/HexFlex.Blazor/Layout/Footer.razor` is static text. No build-info plumbing.

**Red test.** `test_output/test_build_info.py`:
1. Navigate `/`. Read footer text. Assert it matches one of:
   - `"Development Build"` (local/dev)
   - `/Build #\S+ · [0-9a-f]{7}/` (CI)
2. Currently fails: footer says "Blazor WASM".

**Green fix — easiest Blazor-idiomatic approach.** Use assembly metadata attributes set via MSBuild properties.

1. Add to `blazor/HexFlex.Blazor/HexFlex.Blazor.csproj`:
   ```xml
   <PropertyGroup>
     <AppBuildNumber Condition="'$(AppBuildNumber)' == ''">dev</AppBuildNumber>
     <AppCommitSha Condition="'$(AppCommitSha)' == ''">local</AppCommitSha>
   </PropertyGroup>
   <ItemGroup>
     <AssemblyMetadata Include="BuildNumber" Value="$(AppBuildNumber)" />
     <AssemblyMetadata Include="CommitSha" Value="$(AppCommitSha)" />
   </ItemGroup>
   ```
2. New `Services/BuildInfo.cs`:
   ```csharp
   using System.Reflection;
   namespace HexFlex.Blazor.Services;
   public static class BuildInfo
   {
       public static string BuildNumber { get; } = Read("BuildNumber") ?? "dev";
       public static string CommitSha { get; } = Read("CommitSha") ?? "local";
       public static bool IsDevBuild => BuildNumber == "dev" || CommitSha == "local";
       public static string ShortSha => CommitSha.Length >= 7 ? CommitSha[..7] : CommitSha;
       private static string? Read(string key) =>
           typeof(BuildInfo).Assembly
               .GetCustomAttributes<AssemblyMetadataAttribute>()
               .FirstOrDefault(a => a.Key == key)?.Value;
   }
   ```
3. Update `Layout/Footer.razor`:
   ```razor
   <footer class="app-footer">
       <div class="footer-center">
           <span>&copy; 2025 Jon Seidmann</span>
           <span class="footer-separator" aria-hidden="true">&middot;</span>
           <span>MIT Licensed</span>
           <span class="footer-separator" aria-hidden="true">&middot;</span>
           <a href="https://github.com/seidleroni/Hex-Flex-Web"
              target="_blank" rel="noopener noreferrer"
              aria-label="View source code on GitHub">View on Github</a>
       </div>
       <div class="footer-build-info">
           @if (BuildInfo.IsDevBuild)
           {
               <span>Development Build</span>
           }
           else
           {
               <span title="@($"Commit SHA: {BuildInfo.CommitSha}")">
                   Build #@BuildInfo.BuildNumber &middot; @BuildInfo.ShortSha
               </span>
           }
       </div>
   </footer>
   ```
4. CI can now build with `dotnet publish -p:AppBuildNumber=42 -p:AppCommitSha=abc1234...`.

Re-run test. Also build once with explicit props to confirm the non-dev path:
```bash
dotnet build -p:AppBuildNumber=999 -p:AppCommitSha=abcdef1234567890
dotnet run --project blazor/HexFlex.Blazor --no-build
# Manually verify footer shows "Build #999 · abcdef1"
```

---

### Fix 5 — `0x` prefix on hex row addresses (COSMETIC)

**Symptom.** React shows `0x08000000` at the start of each row. Blazor shows `08000000`. (Column header says "ADDRESS" in both.)

**Root cause.** `wwwroot/js/hexViewer.js` and `wwwroot/js/comparisonHexViewer.js` both format addresses with just `C.hexAddr8(rowAddr)`.

**Red test.** `test_output/test_addr_prefix.py`:
1. Load a hex file. Query the first `.hex-addr` element.
2. Assert its text starts with `0x`.
3. Currently fails.

**Green fix.** In both `hexViewer.js` and `comparisonHexViewer.js`, prepend `'0x'` to each address string where it's rendered into a `<span class="hex-addr">`:
```js
html += '<span class="hex-addr">0x' + addrHex + '</span>';
```
(Not the `data-address` attribute — leave that as-is so existing tests like `[data-address="08000000"]` keep working.)

Also check the header row in `HexViewer.razor` / `ComparisonHexViewer.razor`:
```razor
<span class="hex-hdr-addr">ADDRESS</span>
```
— no change needed, the label is generic.

Re-run test. Also run phase4 regression to confirm existing tests that read `.hex-addr` text still pass (they assert against `data-address`, not inner text, but verify).

---

### Fix 6 — Byte + address text selection (FUNCTIONAL)

**Symptom.** In Blazor:
- Selecting the address column yields empty text (uncopiable).
- Selecting across several byte cells yields a string with `\n` between bytes, not a clean concatenation.

React produces `0x08000000` and `00000820` respectively.

**Root cause.**
1. `app.css` has `user-select: none` on `.hex-addr`.
2. `app.css` has `display: flex` on `.hex-bytes`. Browsers treat flex children as block-like when extracting text, inserting newlines between them.

**Red test.** `test_output/test_selection.py` (can crib from the prototype at `test_output/test_selection.py` that already exists from the audit):
1. Load a file. Wait for data rows.
2. Select the first `.hex-addr` span text programmatically with `window.getSelection()`.
3. Assert `sel.toString() === "0x08000000"` (after Fix 5 lands) or matches the row-0 address.
4. Select across the first 4 `.hex-byte:not(.hex-byte-empty)` spans on row 0.
5. Assert `sel.toString()` contains no `\n` and matches the 8-char concatenation of those four bytes.

Currently: addr selection is `''`, byte selection is `'XX\nXX\nXX\nXX'`.

**Green fix.** In `blazor/HexFlex.Blazor/wwwroot/css/app.css`:

1. Remove `user-select: none;` from `.hex-addr`.
2. Change `.hex-bytes`:
   ```css
   .hex-bytes {
       flex-grow: 1;
       /* was: display: flex; gap: 0; */
       display: block;
   }
   .hex-byte {
       display: inline-block;       /* NEW */
       width: 1.625rem;
       text-align: center;
       color: #d1d5db;
       cursor: default;
       border-radius: 2px;
   }
   ```
   This keeps bytes visually packed (fixed-width inline-blocks with no whitespace between them in the HTML, so no gaps render) while making them behave as inline content for selection purposes.

Verify visually:
- `dotnet run` and load a file. Byte grid should look identical (same fixed-width cells, same alignment).
- Diff coloring in compare view should still work (background rectangles on individual inline-block spans still render correctly).
- ASCII column alignment should be unaffected (it's a separate `<span class="hex-ascii">`).

Run phase4 (hex rendering tests) — any visual-alignment assertion must still pass. If `.hex-bytes` flex-grow was propping anything up, inspect and adjust (`.hex-bytes { flex-grow: 1; display: block; }` keeps it growing in the row flex context).

Re-run selection test. Confirm green.

Note on **scroll-wipes-selection**: the JS hex viewer replaces `innerHTML` on every scroll. Even after this fix, a user who starts selecting and then scrolls will lose the selection. That's a separate, larger issue (would need DOM-diffing instead of innerHTML swap) and is **out of scope** for this plan. Document in `docs/dev/BUGS.md` if not already there.

---

## Final verification

After all six fixes land:

1. `dotnet build blazor/HexFlex.sln` — 0 warnings, 0 errors.
2. `dotnet test blazor/HexFlex.sln` — 51/51 pass.
3. `dotnet run --project blazor/HexFlex.Blazor --configuration Release` (server on `:5192`).
4. Run each Playwright suite and the six new tests:
   ```bash
   export PYTHONIOENCODING=utf-8
   uv run python test_phase7_regression.py         # 15/15
   uv run python test_minimap.py                    # 9/9
   uv run python test_e2e_blazor_compare_bytes.py   # 12/12
   uv run python test_e2e_blazor_phase3.py          # 19/19
   uv run python test_e2e_blazor_phase4.py          # 16/16
   uv run python test_output/test_empty_file.py
   uv run python test_output/test_diff_highlight_persist.py
   uv run python test_output/test_footer_position.py
   uv run python test_output/test_build_info.py
   uv run python test_output/test_addr_prefix.py
   uv run python test_output/test_selection.py
   ```
5. Visual spot-check against React (`npm run build && cp test_files/*.hex dist/ && cd dist && uv run python -m http.server 4002`) at `http://localhost:4002` — footer, build info, diff highlight behavior should now match.

Kill the server: `netstat -ano | grep :5192 | grep LISTENING` → `taskkill //PID <pid> //F`.

## Commit strategy

One commit per fix. Commit messages follow the Pass-style pattern already established on this branch (see `git log --oneline` for examples). Each commit message should name the fix and, where relevant, note the root cause briefly.

## Out of scope (defer / skip)

- Pulse animation on address-search highlight (audit item #6) — Blazor uses a solid cyan fill; arguably fine; skip unless user asks.
- Minimap legend wording / position drift (audit #8, #9) — cosmetic.
- Compare-card stats (END vs SEGMENTS) (audit #12) — both are useful; skip.
- Compare-card titles ("File Loaded" vs "File A (Original)") (audit #13) — cosmetic.
- Row height 28 vs 36 (audit #15) — intentional-looking choice; skip.
- Scroll-wipes-selection — larger architectural change; out of scope.
- Contextual compare headers ("Data (Hex) - File B") (audit #4) — skip unless requested; Blazor shows byte offsets 00-0F which is its own useful thing.
