"""Generate a synthetic edge-case corpus of Intel HEX / S-record files.

Independent from the TypeScript writer: records are assembled here by hand, so the
expected memory contents come from the generator, not from the code under test.

Output: test_output/corpus/{valid,invalid,stress}/... and test_output/corpus/manifest.json
Each manifest entry: {file, expect: {fatal?: code, line?, codes?: [...], bytes?: {addr: value},
                       size?: n, start?: {...}}}

Usage: uv run python tests/tools/gen_corpus.py [--stress]   (--stress adds a ~100 MB file)
"""

from __future__ import annotations

import argparse
import json
import random
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CORPUS = ROOT / "test_output" / "corpus"
manifest: list[dict] = []


def rec(rtype: int, offset: int, data: bytes = b"", *, bad_checksum: bool = False) -> str:
    body = bytes([len(data), (offset >> 8) & 0xFF, offset & 0xFF, rtype]) + data
    ck = (-sum(body)) & 0xFF
    if bad_checksum:
        ck ^= 0x5A
    return ":" + (body + bytes([ck])).hex().upper()


def ela(upper: int) -> str:
    return rec(4, 0, upper.to_bytes(2, "big"))


def esa(seg: int) -> str:
    return rec(2, 0, seg.to_bytes(2, "big"))


EOF = ":00000001FF"


def srec(rtype: int, addr: int, data: bytes = b"") -> str:
    ab = {0: 2, 1: 2, 2: 3, 3: 4, 5: 2, 6: 3, 7: 4, 8: 3, 9: 2}[rtype]
    body = bytes([ab + len(data) + 1]) + addr.to_bytes(ab, "big") + data
    return f"S{rtype}" + (body + bytes([0xFF - (sum(body) & 0xFF)])).hex().upper()


def data_records(base: int, payload: bytes, size: int = 32, *, linear: bool = True) -> list[str]:
    """Emit ELA + data records for payload at base (linear addressing)."""
    out: list[str] = []
    cur = -1
    i = 0
    while i < len(payload):
        a = base + i
        upper = a >> 16
        if upper != cur:
            out.append(ela(upper))
            cur = upper
        n = min(size, len(payload) - i, 0x10000 - (a & 0xFFFF))
        out.append(rec(0, a & 0xFFFF, payload[i : i + n]))
        i += n
    return out


def write(kind: str, name: str, lines: list[str] | bytes, expect: dict, eol: str = "\n", final_eol: bool = True,
          deviation: str | None = None) -> None:
    path = CORPUS / kind / name
    path.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(lines, bytes):
        path.write_bytes(lines)
    else:
        text = eol.join(lines) + (eol if final_eol else "")
        path.write_bytes(text.encode("latin-1"))
    entry = {"file": f"{kind}/{name}", "expect": expect}
    if deviation:
        entry["deviation"] = deviation
    manifest.append(entry)


def expect_bytes(base: int, payload: bytes, sample: int = 12) -> dict[str, int]:
    """A few spot-check bytes (first, last, random) as {hexaddr: value}."""
    rnd = random.Random(base ^ len(payload))
    idx = {0, len(payload) - 1, *[rnd.randrange(len(payload)) for _ in range(sample)]}
    return {f"{base + i:X}": payload[i] for i in sorted(idx)}


def gen_valid(rnd: random.Random) -> None:
    p = bytes(rnd.randrange(256) for _ in range(4000))

    # I8HEX: 16-bit addresses only, no extended records
    write("valid", "i8hex.hex", [rec(0, 0x0100 + i, p[i : i + 16]) for i in range(0, 256, 16)] + [EOF],
          {"size": 256, "bytes": expect_bytes(0x100, p[:256])})

    # Typical STM32 layout, CRLF, 32-byte records, start linear
    lines = data_records(0x0800_0000, p, 32) + data_records(0x0808_0000, p[:1000], 32) + [rec(5, 0, (0x0800_0101).to_bytes(4, "big")), EOF]
    write("valid", "stm32_crlf.hex", lines, {"size": 5000, "start": {"kind": "linear", "address": 0x0800_0101},
                                             "bytes": expect_bytes(0x0808_0000, p[:1000])}, eol="\r\n")

    # Same with CR-only and LF, lowercase, no final newline, BOM, indentation, blank lines
    write("valid", "cr_only.hex", data_records(0x1000, p[:500]) + [EOF], {"size": 500}, eol="\r")
    write("valid", "lowercase_nofinal.hex", [l.lower() for l in data_records(0x2000, p[:300])] + [EOF.lower()], {"size": 300}, final_eol=False)
    bom = ("﻿\n  " + "\n\n   ".join(data_records(0x3000, p[:200]) + [EOF]) + "  \n").encode("utf-8")
    write("valid", "bom_whitespace.hex", bom, {"size": 200, "bytes": expect_bytes(0x3000, p[:200])},
          deviation="intentional leniency: UTF-8 BOM and indented records are accepted; intelhex/srec_info/objcopy reject them")

    # Record sizes 1, 16, 255 and zero-length data records
    for size in (1, 16, 255):
        write("valid", f"recsize_{size}.hex", data_records(0x0800_0000, p[:2000], size) + [EOF], {"size": 2000})
    write("valid", "zero_length_records.hex", [rec(0, 0x10, b""), rec(0, 0x20, b"\x01"), rec(0, 0x30, b""), EOF], {"size": 1})

    # Linear record crossing a 64 KiB boundary (no wrap in linear mode)
    write("valid", "linear_cross_64k.hex", [ela(0x0800), rec(0, 0xFFF0, p[:32]), EOF],
          {"size": 32, "bytes": {"800FFF0": p[0], "8010000": p[16], "801000F": p[31]}})

    # Very high addresses (sign bugs above 0x80000000)
    write("valid", "high_addresses.hex", data_records(0xFFFF_FF00, p[:256]) + data_records(0x8000_0000, p[:64]) + [EOF],
          {"size": 320, "bytes": {"FFFFFFFF": p[255], "80000000": p[0]}})

    # Segment addressing (I16HEX), including a 02 → 04 → 02 switch, and start segment address
    lines = [esa(0x1000), rec(0, 0x0000, p[:16]), ela(0x0002), rec(0, 0x0000, p[16:32]), esa(0xF000), rec(0, 0x0010, p[32:48]),
             rec(3, 0, bytes([0x12, 0x34, 0x56, 0x78])), EOF]
    write("valid", "segment_addressing.hex", lines,
          {"size": 48, "start": {"kind": "segment", "cs": 0x1234, "ip": 0x5678},
           "bytes": {"10000": p[0], "20000": p[16], "F0010": p[32]}})

    # Sparse "16 on / 16 off" pathological file (≈ 32k runs)
    lines = [ela(0x0001)]
    for i in range(0, 0x10000, 32):
        lines.append(rec(0, i, p[i % 3000 : i % 3000 + 16]))
    write("valid", "sparse_16on16off.hex", lines + [EOF], {"size": 0x10000 // 2})

    # Two bytes 4 GiB apart
    write("valid", "span_4gib.hex", [rec(0, 0, b"\x01"), ela(0xFFFF), rec(0, 0xFFFF, b"\x02"), EOF],
          {"size": 2, "bytes": {"0": 1, "FFFFFFFF": 2}})

    # Fully padded image with small payload islands (like a 0xFF-filled production image)
    padded = bytearray(b"\xff" * 0x40000)
    for off in (0x100, 0x2000, 0x31000):
        padded[off : off + 64] = p[:64]
    write("valid", "padded_islands.hex", data_records(0x0800_0000, bytes(padded)) + [EOF], {"size": 0x40000})

    # Out-of-order records (descending)
    chunks = [rec(0, a, p[a : a + 16]) for a in range(0, 512, 16)]
    write("valid", "descending_order.hex", [ela(0x0800)] + chunks[::-1] + [EOF], {"size": 512, "bytes": expect_bytes(0x0800_0000, p[:512])})

    # S-records: S19 / S28 / S37
    write("valid", "s19.srec", [srec(0, 0, b"HDR")] + [srec(1, 0x100 + i, p[i : i + 16]) for i in range(0, 256, 16)] + [srec(5, 16), srec(9, 0x100)],
          {"size": 256, "bytes": expect_bytes(0x100, p[:256])})
    write("valid", "s28.srec", [srec(2, 0x12_0000 + i, p[i : i + 32]) for i in range(0, 512, 32)] + [srec(8, 0x12_0000)], {"size": 512})
    write("valid", "s37.srec", [srec(3, 0x0800_0000 + i, p[i : i + 32]) for i in range(0, 1024, 32)] + [srec(7, 0x0800_0101)],
          {"size": 1024, "start": {"kind": "linear", "address": 0x0800_0101}}, eol="\r\n")


def gen_warnings(rnd: random.Random) -> None:
    p = bytes(rnd.randrange(256) for _ in range(512))
    write("warn", "no_eof.hex", data_records(0x0800_0000, p[:64]), {"codes": ["no-eof"], "size": 64})
    write("warn", "after_eof.hex", data_records(0, p[:32]) + [EOF, rec(0, 0x100, p[:16]), "garbage"], {"codes": ["after-eof"], "size": 32})
    write("warn", "overlap_same.hex", data_records(0, p[:64]) + [rec(0, 0x10, p[0x10:0x20]), EOF], {"codes": ["overlap"], "size": 64})
    lines = data_records(0, p[:64]) + [rec(0, 0x10, b"\x00" * 16), EOF]
    write("warn", "overlap_different.hex", lines, {"codes": ["overlap"], "size": 64, "bytes": {"10": 0, "1F": 0, "20": p[0x20]}})
    write("warn", "unknown_type.hex", [rec(0x06, 0, b"\x01\x02")] + data_records(0, p[:16]) + [EOF], {"codes": ["record-type"], "size": 16})
    write("warn", "ela_nonzero_address.hex", [rec(4, 0x1234, b"\x08\x00"), rec(0, 0, p[:16]), EOF], {"codes": ["address-field"], "size": 16, "bytes": {"8000000": p[0]}})
    write("warn", "segment_wrap.hex", [esa(0x1000), rec(0, 0xFFF8, p[:16]), EOF],
          {"codes": ["address-wrap"], "size": 16, "bytes": {"1FFF8": p[0], "1FFFF": p[7], "10000": p[8], "10007": p[15]}})
    write("warn", "duplicate_start.hex", data_records(0, p[:16]) + [rec(5, 0, b"\0\0\0\1"), rec(5, 0, b"\0\0\0\2"), EOF],
          {"codes": ["duplicate-start"], "start": {"kind": "linear", "address": 2}})
    write("warn", "empty.hex", b"", {"codes": ["empty"], "size": 0})
    write("warn", "eof_only.hex", [EOF], {"codes": ["empty"], "size": 0})
    write("warn", "concatenated_twice.hex", data_records(0x0800_0000, p) + data_records(0x0800_0000, p) + [EOF], {"codes": ["overlap"], "size": 512})


def gen_invalid(rnd: random.Random) -> None:
    p = bytes(rnd.randrange(256) for _ in range(256))
    good = data_records(0x0800_0000, p, 16)
    bad = good[:]
    bad[5] = rec(0, 0x40, p[0x40:0x50], bad_checksum=True)
    write("invalid", "bad_checksum.hex", bad + [EOF], {"fatal": "checksum", "line": 6})
    bad = good[:]
    bad[3] = bad[3][:12] + "X" + bad[3][13:]
    write("invalid", "bad_hex_digit.hex", bad + [EOF], {"fatal": "hex-digit", "line": 4, "column": 13})
    bad = good[:]
    bad[7] = bad[7][:-4] + bad[7][-2:]
    write("invalid", "length_mismatch.hex", bad + [EOF], {"fatal": "length-mismatch", "line": 8})
    bad = good[:]
    bad[2] = bad[2] + "0"
    write("invalid", "odd_digits.hex", bad + [EOF], {"fatal": "odd-digits", "line": 3})
    write("invalid", "too_short.hex", good[:2] + [":0000"] + [EOF], {"fatal": "too-short", "line": 3})
    write("invalid", "missing_colon.hex", good[:4] + [good[4][1:]] + good[5:] + [EOF], {"fatal": "start-code", "line": 5})
    write("invalid", "ela_wrong_length.hex", [rec(4, 0, b"\x08")] + [EOF], {"fatal": "record-length", "line": 1})
    write("invalid", "eof_with_data.hex", good[:2] + [rec(1, 0, b"\x00")], {"fatal": "record-length", "line": 3})
    write("invalid", "comment_line.hex", ["# built by tool v1"] + good + [EOF], {"fatal": "start-code", "line": 1})
    write("invalid", "srec_bad_checksum.srec", [srec(1, 0, p[:16])[:-2] + "00", srec(9, 0)], {"fatal": "checksum", "line": 1})
    write("invalid", "binary.bin", bytes(range(256)) * 4, {"fatal": "binary"})
    write("invalid", "elf.elf", b"\x7fELF\x01\x01\x01" + bytes(100), {"fatal": "not-hex"})


def gen_stress(rnd: random.Random) -> None:
    """~100 MB of hex text: ~36 MiB of data in 3 regions, 32-byte records, CRLF."""
    path = CORPUS / "stress" / "stress_100mb.hex"
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="") as f:
        for base, size in ((0x0800_0000, 16 << 20), (0x9000_0000, 16 << 20), (0xC000_0000, 4 << 20)):
            block = rnd.randbytes(size)
            for line in data_records(base, block, 32):
                f.write(line + "\r\n")
        f.write(EOF + "\r\n")
    manifest.append({"file": "stress/stress_100mb.hex", "expect": {"size": 36 << 20}})


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--stress", action="store_true")
    args = ap.parse_args()
    if CORPUS.exists():
        shutil.rmtree(CORPUS)
    rnd = random.Random(20261015)
    gen_valid(rnd)
    gen_warnings(rnd)
    gen_invalid(rnd)
    if args.stress:
        gen_stress(rnd)
    (CORPUS / "manifest.json").write_text(json.dumps(manifest, indent=1))
    print(f"wrote {len(manifest)} files to {CORPUS}")


if __name__ == "__main__":
    main()
