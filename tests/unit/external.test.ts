/**
 * Public firmware from GitHub (tests/tools/fetch_external.py → test_output/external): AVR,
 * Cortex-M, RISC-V, PIC32 (MIPS), PIC16/18, 8051 and micro:bit Universal Hex. Byte-level
 * correctness is checked against intelhex / srec_info / objcopy by tests/tools/cross_validate.py;
 * here: every file opens cleanly, and re-link detection is enabled for exactly the Cortex-M
 * files. Skipped when the files have not been fetched.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseFirmware } from '../../src/core/parse';
import { diffImages } from '../../src/core/diff';
import { classCounts, classifyRegions, detectArch } from '../../src/core/classify';

const DIR = join(__dirname, '../../test_output/external');
const manifest: Array<{ arch: string; file: string; repo: string }> = existsSync(join(DIR, 'manifest.json'))
  ? JSON.parse(readFileSync(join(DIR, 'manifest.json'), 'utf8'))
  : [];
const load = (file: string) => parseFirmware(new Uint8Array(readFileSync(join(DIR, file))));

describe.skipIf(!manifest.length)('external corpus', () => {
  for (const m of manifest) {
    it(`${m.arch}: ${m.file.split('/')[1]}`, () => {
      const r = load(m.file);
      expect(r.errorCount).toBe(0);
      expect(r.image.isEmpty).toBe(false);
      // Universal Hex files carry a V1 (Cortex-M0) and/or V2 (Cortex-M4) image.
      const want = m.arch === 'cortex-m' || m.arch === 'universal-hex' ? 'cortex-m' : 'generic';
      expect(detectArch(r.image, r.image)).toBe(want);
    });
  }

  // Real version pairs (no ground truth): on non-ARM code nothing may be explained away as
  // a Thumb re-link; on ARM pairs classification must finish and account for every region.
  const pairs: Array<[string, string]> = [
    ['cortex-m/Adafruit_nRF52_Bootloader__s140_nrf52_7.2.0_softdevice.hex', 'cortex-m/Adafruit_nRF52_Bootloader__s140_nrf52_7.3.0_softdevice.hex'],
    ['cortex-m/teensy_loader_cli__blink_slow_Teensy35.hex', 'cortex-m/teensy_loader_cli__blink_slow_Teensy36.hex'],
    ['avr/ArduinoCore-avr__optiboot_atmega328.hex', 'avr/optiboot__optiboot_atmega1280.hex'],
    ['avr/teensy_loader_cli__blink_slow_Teensy2.hex', 'avr/teensy_loader_cli__blink_slow_Teensy2pp.hex'],
    ['riscv/CH32V003-GameConsole__tiny_tris.hex', 'riscv/CH32V003-GameConsole__tiny_invaders.hex'],
    ['pic32/PIC32-avrdude-bootloader__FUBARINO_MINI_USB.hex', 'pic32/PIC32-avrdude-bootloader__FUBARINO_MINI_USB_48MHZ.hex'],
  ];
  for (const [a, b] of pairs) {
    it.skipIf(!existsSync(join(DIR, a)) || !existsSync(join(DIR, b)))(`pair ${a.split('__')[1]} → ${b.split('__')[1]}`, () => {
      const A = load(a).image;
      const B = load(b).image;
      const arch = detectArch(A, B);
      const d = diffImages(A, B);
      const infos = classifyRegions(A, B, d.regions);
      expect(infos).toHaveLength(d.regions.length);
      const counts = classCounts(infos);
      if (arch === 'generic') expect(counts.fixup ?? 0).toBe(0);
      console.log(`${a.split('__')[1].padEnd(40)} arch=${arch} regions=${d.regions.length} ${JSON.stringify(counts)}`);
    });
  }
});
