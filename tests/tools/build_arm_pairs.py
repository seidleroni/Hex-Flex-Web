"""Build real Cortex-M firmware pairs with arm-none-eabi-gcc, with ground truth.

Each pair is the same program compiled twice. Version 2 makes known source changes:
  - inserts a new function early in .text (everything after it moves; calls re-link)
  - changes one constant inside a later function   (a real 1–4 byte edit)
  - edits one entry of a const lookup table         (a real data edit)
  - bumps the version string                        (a text change)
The linker map / symbol table gives the address range of every intentionally changed
object in B; tests assert that each of them lands in a *visible* change region (never
hidden as moved / fix-up / padding).

Also builds an ARM-mode (A32, ARM7TDMI) variant: no Cortex-M vector table, so Hex Flex
must treat it as a generic architecture (no Thumb re-link guesses).

Output: test_output/pairs/<name>/{a.hex,b.hex,truth.json}
Usage:  uv run python tests/tools/build_arm_pairs.py
"""

from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "test_output" / "pairs"
BIN = Path(r"C:\Program Files (x86)\Arm GNU Toolchain arm-none-eabi\11.2 2022.02\bin")


def tool(name: str) -> str:
    exe = BIN / f"arm-none-eabi-{name}.exe"
    if exe.exists():
        return str(exe)
    found = shutil.which(f"arm-none-eabi-{name}")
    if not found:
        raise SystemExit(f"arm-none-eabi-{name} not found")
    return found


SOURCE = r"""
#include <stdint.h>
#define VERSION "{version}"
extern uint32_t _estack;
void Reset_Handler(void);
void Default_Handler(void) {{ for (;;) {{}} }}
__attribute__((section(".isr_vector"), used))
void (*const vectors[48])(void) = {{
    (void (*)(void))(&_estack), Reset_Handler, Default_Handler, Default_Handler,
    Default_Handler, Default_Handler, Default_Handler, 0, 0, 0, 0, Default_Handler,
    Default_Handler, 0, Default_Handler, Default_Handler,
}};

const char version_string[] = "firmware " VERSION " built for test";
const uint16_t lut[64] = {{ {lut} }};
volatile uint32_t sink;

{inserted}

__attribute__((noinline)) uint32_t mix(uint32_t a, uint32_t b) {{ return (a * 2654435761u) ^ (b >> 3); }}
__attribute__((noinline)) uint32_t filter(uint32_t x) {{
    uint32_t acc = 0;
    for (int i = 0; i < 64; i++) acc += lut[i] * (x >> (i & 7));
    return acc;
}}
__attribute__((noinline)) uint32_t calibrate(uint32_t raw) {{ return raw * {gain}u / 1000u + {offset}u; }}
{many}
__attribute__((noinline)) uint32_t run(uint32_t seed) {{
    uint32_t s = seed;
    {calls}
    return s;
}}
void Reset_Handler(void) {{
    uint32_t s = 1;
    for (;;) {{ s = run(s) + calibrate(s) + filter(s) + version_string[s & 15]; {extra_call} sink = s; }}
}}
"""

LINKER = """
MEMORY { FLASH (rx) : ORIGIN = 0x08000000, LENGTH = 512K  RAM (rwx) : ORIGIN = 0x20000000, LENGTH = 64K }
_estack = ORIGIN(RAM) + LENGTH(RAM);
SECTIONS {
  .isr_vector : { KEEP(*(.isr_vector)) } > FLASH
  .text : { *(.text*) *(.rodata*) } > FLASH
  .data : { *(.data*) } > RAM AT > FLASH
  .bss : { *(.bss*) *(COMMON) } > RAM
}
"""

ARM7_SOURCE = r"""
#include <stdint.h>
const char version_string[] = "arm7 firmware {version}";
const uint32_t table[32] = {{ {lut} }};
volatile uint32_t sink;
{inserted}
__attribute__((noinline)) uint32_t calibrate(uint32_t raw) {{ return raw * {gain}u / 1000u + {offset}u; }}
{many}
void _start(void) {{ uint32_t s = 1; for (;;) {{ {calls} s += calibrate(s) + table[s & 31] + version_string[s & 7]; {extra_call} sink = s; }} }}
"""

ARM7_LINKER = """
ENTRY(_start)
SECTIONS { . = 0x00000000; .text : { *(.text._start) *(.text*) *(.rodata*) } .data : { *(.data*) } .bss : { *(.bss*) } }
"""


def many_functions(n: int) -> tuple[str, str]:
    funcs = []
    calls = []
    for i in range(n):
        funcs.append(f"__attribute__((noinline)) uint32_t f{i}(uint32_t x) {{ return mix(x + {i * 7 + 3}u, {i * 13 + 1}u) + {i}u; }}")
        calls.append(f"s = f{i}(s);")
    return "\n".join(funcs), " ".join(calls)


def many_functions_arm7(n: int) -> tuple[str, str]:
    funcs = []
    calls = []
    for i in range(n):
        funcs.append(f"__attribute__((noinline)) uint32_t g{i}(uint32_t x) {{ return (x * {i * 2 + 3}u) ^ {i * 97 + 5}u; }}")
        calls.append(f"s = g{i}(s);")
    return "\n".join(funcs), " ".join(calls)


def symbols(elf: Path) -> dict[str, tuple[int, int]]:
    out = subprocess.run([tool("nm"), "-S", "--defined-only", str(elf)], capture_output=True, text=True, check=True).stdout
    syms = {}
    for line in out.splitlines():
        parts = line.split()
        if len(parts) == 4:
            addr, size, _kind, name = parts
            syms[name] = (int(addr, 16), int(size, 16))
    return syms


def build(src: str, ld: str, flags: list[str], work: Path, stem: str) -> tuple[Path, dict[str, tuple[int, int]]]:
    (work / f"{stem}.c").write_text(src)
    (work / f"{stem}.ld").write_text(ld)
    elf = work / f"{stem}.elf"
    subprocess.run([tool("gcc"), *flags, "-Os", "-ffunction-sections", "-fdata-sections", "-nostdlib", "-nostartfiles", "-Wl,--gc-sections,-T," + str(work / f"{stem}.ld"), "-o", str(elf), str(work / f"{stem}.c"), "-lgcc"], check=True)
    hexf = work / f"{stem}.hex"
    subprocess.run([tool("objcopy"), "-O", "ihex", str(elf), str(hexf)], check=True)
    return hexf, symbols(elf)


def pair(name: str, template: str, ld: str, flags: list[str], n_funcs: int, gen) -> None:
    funcs, calls = gen(n_funcs)
    lut_a = ", ".join(str((i * 37) % 1000) for i in range(64 if "lut[64]" in template else 32))
    lut_b_vals = [(i * 37) % 1000 for i in range(64 if "lut[64]" in template else 32)]
    lut_b_vals[20] += 5
    lut_b = ", ".join(map(str, lut_b_vals))
    inserted = "__attribute__((noinline, used)) uint32_t inserted_helper(uint32_t x) { uint32_t r = x; for (int i = 0; i < 9; i++) r = r * 31 + (uint32_t)i; return r; }"
    v1 = template.format(version="1.0.0", lut=lut_a, inserted="", gain=1037, offset=12, many=funcs, calls=calls, extra_call="")
    v2 = template.format(version="1.1.0", lut=lut_b, inserted=inserted, gain=1041, offset=12, many=funcs, calls=calls, extra_call="s += inserted_helper(s);")
    with tempfile.TemporaryDirectory() as td:
        work = Path(td)
        ha, _sa = build(v1, ld, flags, work, "a")
        hb, sb = build(v2, ld, flags, work, "b")
        dest = OUT / name
        dest.mkdir(parents=True, exist_ok=True)
        shutil.copy(ha, dest / "a.hex")
        shutil.copy(hb, dest / "b.hex")
        lut_sym = "lut" if "lut" in sb else "table"
        truth = []
        entry = "Reset_Handler" if "Reset_Handler" in sb else "_start"
        for sym, why in (("calibrate", "constant changed"), (lut_sym, "table entry changed"), ("version_string", "version string"), ("inserted_helper", "inserted function"), (entry, "new call added")):
            if sym in sb:
                a, s = sb[sym]
                truth.append({"symbol": sym, "why": why, "start": a, "end": a + s})
        (dest / "truth.json").write_text(json.dumps({"name": name, "flags": flags, "changes": truth}, indent=1))
        print(f"{name:24} a={ha.stat().st_size:>6} b={hb.stat().st_size:>6}  truth={[t['symbol'] for t in truth]}")


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    pair("gcc-cortex-m4-small", SOURCE, LINKER, ["-mcpu=cortex-m4", "-mthumb"], 12, many_functions)
    pair("gcc-cortex-m4-large", SOURCE, LINKER, ["-mcpu=cortex-m4", "-mthumb"], 160, many_functions)
    pair("gcc-cortex-m0", SOURCE, LINKER, ["-mcpu=cortex-m0plus", "-mthumb"], 60, many_functions)
    pair("gcc-arm7-a32", ARM7_SOURCE, ARM7_LINKER, ["-mcpu=arm7tdmi", "-marm"], 60, many_functions_arm7)


if __name__ == "__main__":
    main()
