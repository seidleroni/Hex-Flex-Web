"""Synthetic v1/v2 firmware pairs for non-ARM architectures, with ground truth.

Each architecture gets an image laid out like real firmware — code made of "functions"
that call each other with that architecture's call encoding, a pointer table in its
pointer format, strings, a data table and (where the part has one) a config area — and
a v2 that makes known changes:
  - inserts a function early in the code (later code moves, every call/pointer re-links)
  - changes a constant inside a later function
  - edits one data-table entry
  - changes a string
  - changes a config byte (PIC18 config words / x86 reset vector area …)
truth.json lists the address ranges (in B) of the intentional changes. The invariant
tested: every one of them lies in a change region Hex Flex shows by default.

The Intel HEX is written here, independently of the TypeScript writer.

Output: test_output/pairs/synthetic-<arch>/{a.hex,b.hex,truth.json}
Usage:  uv run python tests/tools/gen_pairs.py
"""

from __future__ import annotations

import json
import random
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from gen_corpus import EOF, ela, esa, rec  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "test_output" / "pairs"


# ── call / pointer encodings ────────────────────────────────────────────────
def call_8051(at: int, target: int) -> bytes:  # LCALL addr16 (big-endian, absolute)
    return bytes([0x12, target >> 8 & 0xFF, target & 0xFF])


def call_avr(at: int, target: int) -> bytes:  # CALL k: 0x940E, k = word address (LE words)
    k = target // 2
    return bytes([0x0E, 0x94, k & 0xFF, k >> 8 & 0xFF])


def call_pic18(at: int, target: int) -> bytes:  # CALL k: 0xEC kk(7:0), 0xF k(19:8) — LE words
    k = target // 2
    return bytes([k & 0xFF, 0xEC, k >> 8 & 0xFF, 0xF0 | (k >> 16 & 0x0F)])


def call_ppc(at: int, target: int) -> bytes:  # bl rel24 (big-endian, relative)
    off = (target - at) & 0x03FFFFFC
    return (0x48000001 | off).to_bytes(4, "big")


def call_riscv(at: int, target: int) -> bytes:  # jal ra, offset (J-type, LE)
    off = (target - at) & 0x1FFFFF
    imm = ((off >> 20 & 1) << 31) | ((off >> 1 & 0x3FF) << 21) | ((off >> 11 & 1) << 20) | ((off >> 12 & 0xFF) << 12)
    return (imm | (1 << 7) | 0x6F).to_bytes(4, "little")


def call_x86(at: int, target: int) -> bytes:  # call near rel16 (LE, relative to next ip)
    return bytes([0xE8]) + ((target - (at + 3)) & 0xFFFF).to_bytes(2, "little")


ARCHS = {
    #        base,        call,       call size, pointer bytes/endianness, config (address, bytes)
    "8051":  dict(base=0x0000, call=call_8051, csz=3, ptr=(2, "big"), config=None, mode="i8"),
    "avr":   dict(base=0x0000, call=call_avr, csz=4, ptr=(2, "little"), config=None, mode="i8", ptr_words=True),
    "pic18": dict(base=0x0000, call=call_pic18, csz=4, ptr=(2, "little"), config=(0x300000, bytes([0x00, 0x22, 0x1F, 0x1E, 0x00, 0x81, 0x81, 0x00])), mode="i32"),
    "ppc32be": dict(base=0xFFF00000, call=call_ppc, csz=4, ptr=(4, "big"), config=None, mode="i32"),
    "riscv":   dict(base=0x00000000, call=call_riscv, csz=4, ptr=(4, "little"), config=None, mode="i32"),
    "x86-i16": dict(base=0xF0000, call=call_x86, csz=3, ptr=(2, "little"), config=(0xFFFF0, bytes([0xEA, 0x00, 0x00, 0x00, 0xF0])), mode="i16"),
}


def build(arch: str, cfg: dict, version: int, rnd_seed: int) -> tuple[dict[int, bytes], dict[str, tuple[int, int]]]:
    """Return {address: bytes} chunks and named object ranges."""
    rnd = random.Random(rnd_seed)
    base = cfg["base"]
    n_funcs = 40
    body = [bytes(rnd.randrange(256) for _ in range(rnd.randrange(24, 90))) for _ in range(n_funcs)]
    const_func = 30
    inserted = bytes(random.Random(99).randrange(256) for _ in range(48)) if version == 2 else b""
    # Lay out: func0..func4, [inserted], func5..; each function = body + calls to the next two functions
    layout = []
    a = base
    order = list(range(n_funcs))
    starts: dict[int, int] = {}
    ins_at = None
    for i in order:
        if i == 5 and inserted:
            ins_at = a
            a += len(inserted)
        starts[i] = a
        a += len(body[i]) + 2 * cfg["csz"]
    code_end = a
    image: dict[int, bytes] = {}
    objects: dict[str, tuple[int, int]] = {}
    for i in order:
        at = starts[i]
        b = bytearray(body[i])
        if i == const_func:
            b[10:12] = (0x1234 if version == 1 else 0x1270).to_bytes(2, "little")  # a constant inside the function
            objects["constant"] = (at + 10, at + 12)
        for k in (1, 2):
            target = starts[(i + k) % n_funcs]
            b += cfg["call"](at + len(b), target)
        image[at] = bytes(b)
    if inserted:
        image[ins_at] = inserted
        objects["inserted"] = (ins_at, ins_at + len(inserted))
    # Pointer table (function addresses), strings, data table
    psz, endian = cfg["ptr"]
    p = code_end + 16
    ptrs = b"".join(((starts[i] // 2 if cfg.get("ptr_words") else starts[i]) & ((1 << (8 * psz)) - 1)).to_bytes(psz, endian) for i in range(0, n_funcs, 3))
    image[p] = ptrs
    s = p + len(ptrs) + 32
    text = (b"FIRMWARE v1.0.4 (c) EXAMPLE\x00" if version == 1 else b"FIRMWARE v1.0.5 (c) EXAMPLE\x00")
    image[s] = text
    objects["string"] = (s, s + len(text))
    t = s + len(text) + 64
    table = [((i * 37) % 251) for i in range(64)]
    if version == 2:
        table[17] ^= 0x40
    image[t] = bytes(table)
    objects["table"] = (t + 17, t + 18)
    if cfg["config"]:
        ca, cb = cfg["config"]
        cb = bytearray(cb)
        if version == 2:
            cb[1] ^= 0x08
        image[ca] = bytes(cb)
        objects["config"] = (ca + 1, ca + 2)
    return image, objects


def to_hex(image: dict[int, bytes], mode: str, size: int = 16) -> str:
    lines: list[str] = []
    cur = None
    for addr in sorted(image):
        data = image[addr]
        i = 0
        while i < len(data):
            a = addr + i
            if mode == "i8":
                assert a < 0x10000
                hi, off = 0, a
            elif mode == "i16":
                seg = (a >> 4) & 0xF000  # 64 KiB-aligned segment
                hi, off = seg, a - (seg << 4)
                if hi != cur:
                    lines.append(esa(seg))
                    cur = hi
            else:
                hi, off = a >> 16, a & 0xFFFF
                if hi != cur:
                    lines.append(ela(hi))
                    cur = hi
            n = min(size, len(data) - i, 0x10000 - off)
            lines.append(rec(0, off, data[i : i + n]))
            i += n
    lines.append(EOF)
    return "\r\n".join(lines) + "\r\n"


def main() -> None:
    for arch, cfg in ARCHS.items():
        a_img, _ = build(arch, cfg, 1, 1234)
        b_img, objs = build(arch, cfg, 2, 1234)
        dest = OUT / f"synthetic-{arch}"
        dest.mkdir(parents=True, exist_ok=True)
        (dest / "a.hex").write_text(to_hex(a_img, cfg["mode"]), newline="")
        (dest / "b.hex").write_text(to_hex(b_img, cfg["mode"]), newline="")
        truth = {"name": f"synthetic-{arch}", "changes": [{"symbol": k, "start": v[0], "end": v[1]} for k, v in objs.items()]}
        (dest / "truth.json").write_text(json.dumps(truth, indent=1))
        print(f"{arch:8} truth={list(objs)}")


if __name__ == "__main__":
    main()
