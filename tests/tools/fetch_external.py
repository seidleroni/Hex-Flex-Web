"""Fetch a curated set of real-world Intel HEX files from public GitHub repositories.

These widen the test corpus beyond the STM32 packages on this machine: AVR (Arduino,
Optiboot, Teensy 2), Cortex-M0+/M3/M4/M7 (Teensy 3/4, Nordic SoftDevices, micro:bit
Universal Hex with custom record types), RISC-V (CH32V003), MIPS (PIC32), PIC16/PIC18
(8-bit, word-addressed parts with config words) and 8051 (Keil / SDCC).

The files are downloaded to test_output/external/<arch>/ (gitignored — licences vary;
they are never committed) and recorded in test_output/external/manifest.json with the
commit they came from and their SHA-256. They are treated purely as data.

Usage: uv run python tests/tools/fetch_external.py
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "test_output" / "external"

# (arch, repo, path)
SOURCES: list[tuple[str, str, str]] = [
    # ── AVR ──
    ("avr", "arduino/ArduinoCore-avr", "bootloaders/optiboot/optiboot_atmega328.hex"),
    ("avr", "arduino/ArduinoCore-avr", "bootloaders/atmega/ATmegaBOOT_168_atmega328.hex"),
    ("avr", "arduino/ArduinoCore-avr", "bootloaders/atmega/ATmegaBOOT_168_atmega1280.hex"),
    ("avr", "arduino/ArduinoCore-avr", "bootloaders/caterina/Caterina-Leonardo.hex"),
    ("avr", "arduino/ArduinoCore-avr", "bootloaders/stk500v2/stk500boot_v2_mega2560.hex"),
    ("avr", "Optiboot/optiboot", "optiboot/examples/hex-with-FFs.hex"),
    ("avr", "Optiboot/optiboot", "optiboot/bootloaders/optiboot/optiboot_atmega1280.hex"),
    ("avr", "Optiboot/optiboot", "optiboot/bootloaders/optiboot/optiboot_atmega644p.hex"),
    ("avr", "PaulStoffregen/teensy_loader_cli", "blink_slow_Teensy2.hex"),
    ("avr", "PaulStoffregen/teensy_loader_cli", "blink_slow_Teensy2pp.hex"),
    # ── ARM Cortex-M ──
    ("cortex-m", "PaulStoffregen/teensy_loader_cli", "blink_slow_Teensy30.hex"),
    ("cortex-m", "PaulStoffregen/teensy_loader_cli", "blink_slow_Teensy32.hex"),
    ("cortex-m", "PaulStoffregen/teensy_loader_cli", "blink_slow_Teensy35.hex"),
    ("cortex-m", "PaulStoffregen/teensy_loader_cli", "blink_slow_Teensy36.hex"),
    ("cortex-m", "PaulStoffregen/teensy_loader_cli", "blink_slow_Teensy40.hex"),
    ("cortex-m", "PaulStoffregen/teensy_loader_cli", "blink_slow_Teensy41.hex"),
    ("cortex-m", "PaulStoffregen/teensy_loader_cli", "blink_slow_TeensyLC.hex"),
    ("cortex-m", "PaulStoffregen/teensy_loader_cli", "blink_slow_TeensyMM.hex"),
    ("cortex-m", "adafruit/Adafruit_nRF52_Bootloader", "lib/softdevice/mbr/hex/mbr_nrf52_2.4.1_mbr.hex"),
    ("cortex-m", "adafruit/Adafruit_nRF52_Bootloader", "lib/softdevice/s132_nrf52_6.1.1/s132_nrf52_6.1.1_softdevice.hex"),
    ("cortex-m", "adafruit/Adafruit_nRF52_Bootloader", "lib/softdevice/s140_nrf52_6.1.1/s140_nrf52_6.1.1_softdevice.hex"),
    ("cortex-m", "adafruit/Adafruit_nRF52_Bootloader", "lib/softdevice/s140_nrf52_7.2.0/s140_nrf52_7.2.0_softdevice.hex"),
    ("cortex-m", "adafruit/Adafruit_nRF52_Bootloader", "lib/softdevice/s140_nrf52_7.3.0/s140_nrf52_7.3.0_softdevice.hex"),
    ("cortex-m", "openwch/ch32v003", "CH32V003_1Line_Base_on_CH32F103/CH32V003_1Line_SDIO_Program_Base_on_CH32F103/CH32V003_1Line/CH32V003_1Line/CH32V003_1Line/obj/CH32V003_1Line.hex"),
    # micro:bit Universal Hex: custom record types 0x0A–0x0E, two images in one file
    ("universal-hex", "microbit-foundation/microbit-universal-hex", "src/__tests__/hex-files/1-duck-umbrella-16.hex"),
    ("universal-hex", "microbit-foundation/microbit-universal-hex", "src/__tests__/hex-files/1-duck-umbrella-32.hex"),
    ("universal-hex", "microbit-foundation/microbit-universal-hex", "src/__tests__/hex-files/2-ghost-music-16.hex"),
    ("universal-hex", "microbit-foundation/microbit-universal-hex", "src/__tests__/hex-files/2-ghost-music-32.hex"),
    ("universal-hex", "microbit-foundation/microbit-universal-hex", "src/__tests__/hex-files/combined-16-blocks-1-9901-2-9903.hex"),
    ("universal-hex", "microbit-foundation/microbit-universal-hex", "src/__tests__/hex-files/combined-32-sections-1-9901-2-9903.hex"),
    # ── RISC-V (CH32V003, GCC) ──
    ("riscv", "wagiminator/CH32V003-GameConsole", "software/tiny_tris/bin/tiny_tris.hex"),
    ("riscv", "wagiminator/CH32V003-GameConsole", "software/tiny_invaders/bin/tiny_invaders.hex"),
    ("riscv", "wagiminator/CH32V003-GameConsole", "software/tiny_arkanoid/bin/tiny_arkanoid.hex"),
    ("riscv", "wagiminator/Development-Boards", "CH32V003A4M6_DevBoard/software/blink/bin/blink.hex"),
    ("riscv", "wagiminator/Development-Boards", "CH32V003A4M6_DevBoard/software/tinybasic/bin/tinybasic.hex"),
    ("riscv", "wagiminator/Development-Boards", "CH32V003A4M6_DevBoard/software/oled_gfx/bin/oled_gfx.hex"),
    # ── MIPS (PIC32) ──
    ("pic32", "chipKIT32/PIC32-avrdude-bootloader", "BootloadersCurrent-hex/FUBARINO_MINI_USB.hex"),
    ("pic32", "chipKIT32/PIC32-avrdude-bootloader", "BootloadersCurrent-hex/FUBARINO_MINI_USB_48MHZ.hex"),
    ("pic32", "chipKIT32/PIC32-avrdude-bootloader", "BootloadersCurrent-hex/MICROCHIP_MZ_STARTER_KIT.hex"),
    ("pic32", "chipKIT32/PIC32-avrdude-bootloader", "update-sketches/MPIDE-bootloader-Max32.X.production.hex"),
    ("pic32", "sergev/pic32-usb-bootloader", "fubarino/bootloader.hex"),
    ("pic32", "sergev/pic32-usb-bootloader", "maximite/bootloader.hex"),
    # ── PIC18 / PIC16 ──
    ("pic8", "monaambh/FIRMWARE_PIC18F4550", "PIC18F4550_CDC_USB1.hex"),
    ("pic8", "LuisGutierrezRaygoza/Pong-Game--PIC18F4550", "HEXITO.hex"),
    ("pic8", "ensarkarabudak/PIC-16F877A", "EEPROM/EEPROM/eeprom.HEX"),
    ("pic8", "ensarkarabudak/PIC-16F877A", "LCD/LCD - 10 bit ADC/10BITLCD.HEX"),
    ("pic8", "ensarkarabudak/PIC-16F877A", "LCD/Temel LCD Kullanımı/PicBasic/LCD_DENEME2.HEX"),
    ("pic8", "ensarkarabudak/PIC-16F877A", "Timer/TMR0-SAAT/ODEV3.HEX"),
    # ── 8051 ──
    ("8051", "suthikshasampath/8051-Projects", "8051-Projects/7 Segment/7 sement 0-99.hex"),
    ("8051", "suthikshasampath/8051-Projects", "8051-Projects/Lcd/lcd right to left.hex"),
    ("8051", "suthikshasampath/8051-Projects", "8051-Projects/Led/Led 0xAA.hex"),
    ("8051", "FarhadGazi/Smart-Door-lock-system-using-microcontroller-8051", "Cse331_project/finalp/Objects/331project.hex"),
]


def _token() -> str | None:
    """A GitHub token (GITHUB_TOKEN, or the gh CLI's) avoids the 60 requests/hour API limit."""
    if os.environ.get("GITHUB_TOKEN"):
        return os.environ["GITHUB_TOKEN"]
    if shutil.which("gh"):
        r = subprocess.run(["gh", "auth", "token"], capture_output=True, text=True)
        if r.returncode == 0 and r.stdout.strip():
            return r.stdout.strip()
    return None


TOKEN = _token()


def get(url: str) -> bytes:
    headers = {"User-Agent": "hexflex-tests"}
    if TOKEN and url.startswith("https://api.github.com/"):
        headers["Authorization"] = f"Bearer {TOKEN}"
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    # Keep the commit each repo was pinned to on the first fetch (reproducible, and no API
    # call needed); pass --refresh to re-pin to the current default branch.
    old = OUT / "manifest.json"
    prev = json.loads(old.read_text(encoding="utf-8")) if old.exists() and "--refresh" not in os.sys.argv else []
    commits: dict[str, str] = {m["repo"]: m["commit"] for m in prev}
    have = {(m["repo"], m["path"]): m for m in prev}
    manifest = []
    for arch, repo, path in SOURCES:
        m = have.get((repo, path))
        if m and (OUT / m["file"]).exists() and hashlib.sha256((OUT / m["file"]).read_bytes()).hexdigest() == m["sha256"]:
            manifest.append(m)
            continue
        if repo not in commits:
            info = json.loads(get(f"https://api.github.com/repos/{repo}"))
            branch = info["default_branch"]
            commits[repo] = json.loads(get(f"https://api.github.com/repos/{repo}/commits/{branch}"))["sha"]
            time.sleep(0.5)
        sha = commits[repo]
        url = f"https://raw.githubusercontent.com/{repo}/{sha}/{urllib.parse.quote(path)}"
        data = get(url)
        parent = Path(path).parent.name
        stem = Path(path).name if Path(path).name.lower() not in ("bootloader.hex",) else f"{parent}_{Path(path).name}"
        name = f"{repo.split("/")[1]}__{stem}".replace(" ", "_")
        dest = OUT / arch / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
        manifest.append({"arch": arch, "repo": repo, "commit": sha, "path": path, "file": f"{arch}/{name}", "size": len(data), "sha256": hashlib.sha256(data).hexdigest()})
        print(f"{arch:14} {len(data):>9}  {name}")
    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=1), encoding="utf-8")
    print(f"{len(manifest)} files → {OUT}")


if __name__ == "__main__":
    main()
