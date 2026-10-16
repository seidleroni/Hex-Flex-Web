import { describe, expect, it } from 'vitest';
import { FLASH_LAYOUTS, sectorChanges, sectorUsage, sectorsOf, suggestLayout, uniformLayout } from '../../src/core/flash';
import { imageFrom } from '../../src/core/image';
import { diffImages } from '../../src/core/diff';

const total = (id: string) => {
  const s = sectorsOf(FLASH_LAYOUTS.find((l) => l.id === id)!);
  return { n: s.length, bytes: s.reduce((t, x) => t + (x.end - x.start), 0), s };
};

describe('flash layouts', () => {
  it('presets have the documented sizes and sector counts', () => {
    expect(total('stm32f76x-2m-single')).toMatchObject({ n: 12, bytes: 2 * 1024 * 1024 });
    expect(total('stm32f76x-2m-dual')).toMatchObject({ n: 24, bytes: 2 * 1024 * 1024 });
    expect(total('stm32f74x-1m')).toMatchObject({ n: 8, bytes: 1024 * 1024 });
    expect(total('stm32f4-1m')).toMatchObject({ n: 12, bytes: 1024 * 1024 });
    expect(total('stm32f42x-2m')).toMatchObject({ n: 24, bytes: 2 * 1024 * 1024 });
    expect(total('stm32h74x-2m')).toMatchObject({ n: 16, bytes: 2 * 1024 * 1024 });
    expect(total('stm32l4-1m')).toMatchObject({ n: 512, bytes: 1024 * 1024 });
    // F76x single bank: sector 5 starts at 0x08040000, sector 11 ends at 0x08200000
    const { s } = total('stm32f76x-2m-single');
    expect(s[5].start).toBe(0x0804_0000);
    expect(s[11].end).toBe(0x0820_0000);
    // Sectors are contiguous and sorted within every preset
    for (const l of FLASH_LAYOUTS) {
      const ss = sectorsOf(l);
      for (let i = 1; i < ss.length; i++) expect(ss[i].start).toBeGreaterThanOrEqual(ss[i - 1].end);
    }
  });

  it('usage counts defined and programmed (non-FF) bytes, and data outside flash', () => {
    const layout = uniformLayout(0x1000, 0x100, 4);
    const img = imageFrom([
      [0x1000, [1, 2, 0xff, 0xff]],
      [0x1210, [3]],
      [0x0ff0, [9]], // before flash
    ]);
    const { usage, outside } = sectorUsage(img, sectorsOf(layout));
    expect(usage.map((u) => [u.defined, u.programmed])).toEqual([
      [4, 2],
      [0, 0],
      [1, 1],
      [0, 0],
    ]);
    expect(outside).toBe(1);
  });

  it('changes per sector, including spans that cross sector boundaries and fall outside', () => {
    const layout = uniformLayout(0x1000, 0x100, 3);
    const A = imageFrom([[0x0f00, new Array(0x500).fill(0)]]);
    const B = imageFrom([[0x0f00, new Array(0x500).fill(0).map((v, i) => (i >= 0xf8 && i < 0x108) || i === 0x2ff ? 1 : v)]]);
    const d = diffImages(A, B);
    const { changed, outside } = sectorChanges(d.spans, sectorsOf(layout));
    // bytes 0x0FF8–0x1007: 8 outside, 8 in sector 0; byte 0x11FF in sector 1
    expect(changed).toEqual([8, 1, 0]);
    expect(outside).toBe(8);
  });

  it('suggests a 2 MB STM32F7 layout for a typical package', () => {
    expect(suggestLayout(imageFrom([[0x081f_fe00, [1]], [0x0800_0000, [1]]]))?.id).toBe('stm32f76x-2m-single');
    expect(suggestLayout(imageFrom([[0x2000_0000, [1]]]))).toBeNull();
  });
});
