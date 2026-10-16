"""Cross-validate the Hex Flex core against independent tools on a corpus of real files.

Oracles (none of them share code with Hex Flex):
  intelhex   - Python library: defined runs + bytes (SHA-256 per run), start address
  srec_info  - SRecord 1.63: defined ranges, start address
  objcopy    - GNU arm-none-eabi-objcopy: flat binary (gaps = 0x00) SHA-256

Usage:
  uv run python tests/tools/cross_validate.py [DIR_OR_GLOB ...] [--intelhex-max-mb 25]

Default corpus: the real firmware folders listed in tests/real_corpus.local.json, the
synthetic corpus in test_output/corpus and the public files fetched by fetch_external.py
(AVR, Cortex-M, RISC-V, PIC32, PIC16/18, 8051) in test_output/external. Missing folders
are skipped. Files are de-duplicated by content hash.
Writes test_output/cross_validate.json and prints a summary; exit code 1 on any mismatch.
"""

from __future__ import annotations

import argparse
import glob
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tests"))
import local_corpus  # noqa: E402
OUT = ROOT / "test_output"
CLI = ROOT / "dist-cli" / "hexflex.mjs"

DEFAULT_SOURCES = [
    *local_corpus.corpus_globs(),
    str(ROOT / "test_output" / "corpus" / "valid" / "*"),
    str(ROOT / "test_output" / "external" / "**" / "*.hex"),
]
# Configured in tests/real_corpus.local.json, else from PATH (CI: apt packages).
SREC_INFO = local_corpus.tool("srec_info", "srec_info")
OBJCOPY = local_corpus.tool("objcopy", "arm-none-eabi-objcopy")
MAX_BINARY_SPAN = 64 * 1024 * 1024


def sha256(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def collect(sources: list[str]) -> list[Path]:
    seen: dict[str, Path] = {}
    for src in sources:
        pattern = src if any(c in src for c in "*?") else os.path.join(src, "**", "*")
        for p in glob.glob(pattern, recursive=True):
            path = Path(p)
            if not path.is_file() or path.suffix.lower() not in (".hex", ".ihex", ".srec", ".s19", ".s28", ".s37", ".mot", ".txt"):
                continue
            h = hashlib.sha256(path.read_bytes()).hexdigest()
            seen.setdefault(h, path)
    return sorted(seen.values(), key=lambda p: p.stat().st_size)


def run_cli(paths: list[Path]) -> dict[str, dict]:
    out: dict[str, dict] = {}
    # Batch to keep command lines short on Windows.
    for i in range(0, len(paths), 40):
        batch = [str(p) for p in paths[i : i + 40]]
        res = subprocess.run(["node", str(CLI), "info", "--json", *batch], capture_output=True, text=True, encoding="utf-8")
        if res.returncode != 0:
            raise SystemExit(f"CLI failed: {res.stderr}")
        for line in res.stdout.splitlines():
            j = json.loads(line)
            out[j["path"]] = j
    return out


def oracle_intelhex(path: Path) -> dict:
    from intelhex import IntelHex  # noqa: PLC0415

    ih = IntelHex()
    try:
        ih.loadhex(str(path))
    except Exception as e:  # intelhex rejects overlaps and other things we accept with warnings
        return {"rejected": f"{type(e).__name__}: {e}"}
    runs = []
    for start, stop in ih.segments():
        data = ih.tobinstr(start=start, end=stop - 1)
        runs.append({"start": start, "length": stop - start, "sha256": sha256(data)})
    sa = ih.start_addr
    start = None
    if sa and "EIP" in sa:
        start = {"kind": "linear", "address": sa["EIP"]}
    elif sa and "CS" in sa:
        start = {"kind": "segment", "cs": sa["CS"], "ip": sa["IP"]}
    return {"runs": runs, "start": start}


DATA_RE = re.compile(r"^(?:Data:)?\s+([0-9A-F]+) - ([0-9A-F]+)$")


def oracle_srec_info(path: Path, fmt: str) -> dict | None:
    if not os.path.exists(SREC_INFO):
        return None
    res = subprocess.run([SREC_INFO, str(path), "-Intel" if fmt == "ihex" else "-Motorola"], capture_output=True, text=True)
    if res.returncode != 0:
        return {"rejected": res.stderr.strip()[:300]}
    ranges = []
    start = None
    for line in res.stdout.splitlines():
        m = DATA_RE.match(line.rstrip())
        if m:
            ranges.append([int(m.group(1), 16), int(m.group(2), 16)])
        elif line.startswith("Execution Start Address:"):
            start = int(line.split(":")[1].strip(), 16)
    return {"ranges": ranges, "start": start, "warnings": res.stderr.strip()[:300]}


def oracle_objcopy(path: Path, fmt: str, span: int) -> str | None:
    if not os.path.exists(OBJCOPY) or span > MAX_BINARY_SPAN:
        return None
    with tempfile.TemporaryDirectory() as td:
        out = os.path.join(td, "out.bin")
        res = subprocess.run([OBJCOPY, "-I", "ihex" if fmt == "ihex" else "srec", "-O", "binary", str(path), out], capture_output=True, text=True)
        if res.returncode != 0:
            return "rejected: " + res.stderr.strip()[:200]
        return sha256(Path(out).read_bytes())


def load_deviations() -> dict[str, str]:
    """Synthetic files where the oracles are known to disagree with the spec (or we are intentionally lenient)."""
    m = ROOT / "test_output" / "corpus" / "manifest.json"
    if not m.exists():
        return {}
    out = {}
    for e in json.loads(m.read_text()):
        if "deviation" in e:
            out[str((ROOT / "test_output" / "corpus" / e["file"]).resolve()).lower()] = e["deviation"]
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("sources", nargs="*")
    ap.add_argument("--intelhex-max-mb", type=float, default=25)
    args = ap.parse_args()

    if not CLI.exists():
        raise SystemExit("Build the CLI first: npm run build:cli")
    OUT.mkdir(exist_ok=True)
    files = collect(args.sources or DEFAULT_SOURCES)
    print(f"{len(files)} unique files")
    t0 = time.time()
    ours = run_cli(files)
    print(f"hexflex parsed all in {time.time() - t0:.1f}s (incl. hashing); total parse time {sum(j.get('parse_ms', 0) for j in ours.values()) / 1000:.2f}s")

    deviations = load_deviations()
    report = []
    failures = 0
    for path in files:
        j = ours[str(path)]
        entry: dict = {"file": str(path), "size": path.stat().st_size, "checks": {}}
        if "fatal" in j:
            entry["ours"] = {"fatal": j["fatal"]}
        else:
            entry["ours"] = {"defined": j["defined_bytes"], "runs": len(j["runs"]), "warnings": j["warnings"], "parse_ms": j["parse_ms"]}
        fmt = j.get("format", "ihex")
        wraps = any(d.get("code") == "address-wrap" for d in j.get("diagnostics", []))
        overlaps = j.get("overlap_bytes", 0) > 0
        if j.get("universal"):
            # Record types 0A–0E are micro:bit-specific; no general tool reads them. Checked
            # against the micro:bit Foundation's library in tests/unit/universal.test.ts.
            entry["checks"]["universal-hex"] = "skipped (oracle: @microbit/microbit-universal-hex unit tests)"
            report.append(entry)
            print(f"ok   {path.name[:60]:60} {entry['checks']}")
            continue

        # intelhex
        if fmt == "ihex" and path.stat().st_size <= args.intelhex_max_mb * 1024 * 1024:
            ih = oracle_intelhex(path)
            if "rejected" in ih:
                ok = "fatal" in j or overlaps or j.get("warnings", 0) > 0 or j.get("errors", 0) > 0
                entry["checks"]["intelhex"] = "rejected-both" if ok else f"MISMATCH intelhex rejected: {ih['rejected']}"
            elif "fatal" in j:
                entry["checks"]["intelhex"] = f"MISMATCH we rejected ({j['fatal']['message']}), intelhex accepted"
            elif wraps:
                entry["checks"]["intelhex"] = "skipped (segment wrap: intelhex does not implement the spec)"
            else:
                runs_ok = ih["runs"] == j["runs"]
                start_ok = ih["start"] == j["start"]
                entry["checks"]["intelhex"] = "ok" if runs_ok and start_ok else f"MISMATCH runs={runs_ok} start={start_ok}"

        if "fatal" not in j:
            si = oracle_srec_info(path, fmt)
            if si is not None:
                if "rejected" in si:
                    entry["checks"]["srec_info"] = "rejected: " + si["rejected"]
                else:
                    ours_ranges = [[r["start"], r["start"] + r["length"] - 1] for r in j["runs"]]
                    st = j["start"]
                    ours_start = None if not st else st["address"] if st["kind"] == "linear" else st["cs"] * 16 + st["ip"]
                    ok = si["ranges"] == ours_ranges and (si["start"] is None or si["start"] == ours_start)
                    entry["checks"]["srec_info"] = "ok" if ok else f"MISMATCH ranges={si['ranges'][:6]} ours={ours_ranges[:6]}"
            mixed_02_04 = "02" in j["records"]["byType"] and "04" in j["records"]["byType"]
            if mixed_02_04:
                entry["checks"]["objcopy"] = "skipped (BFD adds 02 and 04 bases instead of replacing; non-standard)"
            elif j["defined_bytes"] and not wraps:
                span = j["max_address"] - j["min_address"] + 1
                oc = oracle_objcopy(path, fmt, span)
                if oc is not None:
                    entry["checks"]["objcopy"] = "ok" if oc == j["binary_fill00_sha256"] else f"MISMATCH {oc[:16]} vs {str(j['binary_fill00_sha256'])[:16]}"

        dev = deviations.get(str(path.resolve()).lower())
        if dev:
            entry["deviation"] = dev
            for k, v in entry["checks"].items():
                if v.startswith("MISMATCH"):
                    entry["checks"][k] = "expected-deviation " + v[9:]
        bad = [k for k, v in entry["checks"].items() if v.startswith("MISMATCH")]
        failures += bool(bad)
        report.append(entry)
        status = "FAIL " + ",".join(bad) if bad else "ok  "
        print(f"{status} {path.name[:60]:60} {entry['checks']}")

    (OUT / "cross_validate.json").write_text(json.dumps(report, indent=1))
    counts: dict[str, dict[str, int]] = {}
    for e in report:
        for k, v in e["checks"].items():
            counts.setdefault(k, {}).setdefault(v.split(" ")[0], 0)
            counts[k][v.split(" ")[0]] += 1
    print("\nSummary:", json.dumps(counts))
    print(f"{failures} file(s) with mismatches out of {len(report)}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
