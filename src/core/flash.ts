/**
 * Flash memory maps (sector layouts) and per-sector usage / change analysis.
 * Sector sizes are from the STM32 reference manuals (RM0410, RM0385, RM0090, RM0433, RM0351).
 */
import type { MemoryImage } from './image';

export interface SectorRun {
  count: number;
  size: number;
}

export interface FlashBank {
  name: string;
  start: number;
  sectors: SectorRun[];
}

export interface FlashLayout {
  id: string;
  name: string;
  banks: FlashBank[];
  note?: string;
}

const K = 1024;

export const FLASH_LAYOUTS: readonly FlashLayout[] = [
  {
    id: 'stm32f76x-2m-single',
    name: 'F76x/77x · 2 MB · 1 bank',
    banks: [{ name: 'Flash', start: 0x0800_0000, sectors: [{ count: 4, size: 32 * K }, { count: 1, size: 128 * K }, { count: 7, size: 256 * K }] }],
    note: 'nDBANK = 1 (default). RM0410.',
  },
  {
    id: 'stm32f76x-2m-dual',
    name: 'F76x/77x · 2 MB · 2 banks',
    banks: [
      { name: 'Bank 1', start: 0x0800_0000, sectors: [{ count: 4, size: 16 * K }, { count: 1, size: 64 * K }, { count: 7, size: 128 * K }] },
      { name: 'Bank 2', start: 0x0810_0000, sectors: [{ count: 4, size: 16 * K }, { count: 1, size: 64 * K }, { count: 7, size: 128 * K }] },
    ],
    note: 'nDBANK = 0. RM0410.',
  },
  {
    id: 'stm32f74x-1m',
    name: 'F74x/75x · 1 MB',
    banks: [{ name: 'Flash', start: 0x0800_0000, sectors: [{ count: 4, size: 32 * K }, { count: 1, size: 128 * K }, { count: 3, size: 256 * K }] }],
    note: 'RM0385.',
  },
  {
    id: 'stm32f4-1m',
    name: 'F40x/41x · 1 MB',
    banks: [{ name: 'Flash', start: 0x0800_0000, sectors: [{ count: 4, size: 16 * K }, { count: 1, size: 64 * K }, { count: 7, size: 128 * K }] }],
    note: 'RM0090.',
  },
  {
    id: 'stm32f42x-2m',
    name: 'F42x/43x · 2 MB · 2 banks',
    banks: [
      { name: 'Bank 1', start: 0x0800_0000, sectors: [{ count: 4, size: 16 * K }, { count: 1, size: 64 * K }, { count: 7, size: 128 * K }] },
      { name: 'Bank 2', start: 0x0810_0000, sectors: [{ count: 4, size: 16 * K }, { count: 1, size: 64 * K }, { count: 7, size: 128 * K }] },
    ],
    note: 'RM0090.',
  },
  {
    id: 'stm32h74x-2m',
    name: 'H74x/75x · 2 MB',
    banks: [
      { name: 'Bank 1', start: 0x0800_0000, sectors: [{ count: 8, size: 128 * K }] },
      { name: 'Bank 2', start: 0x0810_0000, sectors: [{ count: 8, size: 128 * K }] },
    ],
    note: 'RM0433.',
  },
  {
    id: 'stm32l4-1m',
    name: 'L4 · 1 MB · 2 KB pages',
    banks: [
      { name: 'Bank 1', start: 0x0800_0000, sectors: [{ count: 256, size: 2 * K }] },
      { name: 'Bank 2', start: 0x0808_0000, sectors: [{ count: 256, size: 2 * K }] },
    ],
    note: 'Dual-bank mode. RM0351.',
  },
];

export interface Sector {
  index: number;
  bank: string;
  start: number;
  /** Exclusive. */
  end: number;
}

export function sectorsOf(layout: FlashLayout): Sector[] {
  const out: Sector[] = [];
  for (const bank of layout.banks) {
    let a = bank.start;
    let n = 0;
    for (const run of bank.sectors) {
      for (let i = 0; i < run.count; i++) {
        out.push({ index: n++, bank: bank.name, start: a, end: a + run.size });
        a += run.size;
      }
    }
  }
  return out;
}

/** A generic layout: `count` uniform sectors of `size` bytes from `start`. */
export function uniformLayout(start: number, size: number, count: number): FlashLayout {
  return { id: `uniform-${start}-${size}-${count}`, name: `${count} × ${size / K} KB from 0x${start.toString(16).toUpperCase()}`, banks: [{ name: 'Flash', start, sectors: [{ count, size }] }] };
}

export interface SectorUsage {
  sector: Sector;
  /** Defined bytes in the sector. */
  defined: number;
  /** Defined bytes that are not 0xFF (actually programmed content). */
  programmed: number;
}

export function sectorUsage(image: MemoryImage, sectors: readonly Sector[]): { usage: SectorUsage[]; outside: number } {
  let inside = 0;
  const usage = sectors.map((sector) => {
    let defined = 0;
    let programmed = 0;
    for (const r of image.runs(sector.start, sector.end)) {
      defined += r.bytes.length;
      for (let i = 0; i < r.bytes.length; i++) if (r.bytes[i] !== 0xff) programmed++;
    }
    inside += defined;
    return { sector, defined, programmed };
  });
  return { usage, outside: image.size - inside };
}

/** Changed bytes per sector, from diff spans (any change means the sector must be reprogrammed). */
export function sectorChanges(
  spans: { starts: ArrayLike<number>; ends: ArrayLike<number>; length: number },
  sectors: readonly Sector[],
): { changed: number[]; outside: number } {
  const changed = new Array<number>(sectors.length).fill(0);
  let outside = 0;
  // Sectors are sorted by address; walk spans and sectors together.
  let si = 0;
  for (let i = 0; i < spans.length; i++) {
    let s = spans.starts[i];
    const e = spans.ends[i];
    while (s < e) {
      while (si < sectors.length && sectors[si].end <= s) si++;
      if (si >= sectors.length || s < sectors[si].start) {
        // Not in any sector up to the next sector start.
        const next = si < sectors.length ? Math.min(e, sectors[si].start) : e;
        outside += next - s;
        s = next;
        continue;
      }
      const cut = Math.min(e, sectors[si].end);
      changed[si] += cut - s;
      s = cut;
    }
  }
  return { changed, outside };
}

/** Pick a plausible preset for an image (largest STM32 2 MB/1 MB part covering it), or null. */
export function suggestLayout(image: MemoryImage): FlashLayout | null {
  if (image.isEmpty || image.start < 0x0800_0000) return null;
  const end = image.end;
  if (end <= 0x0810_0000) return FLASH_LAYOUTS.find((l) => l.id === 'stm32f74x-1m') ?? null;
  if (end <= 0x0820_0000) return FLASH_LAYOUTS.find((l) => l.id === 'stm32f76x-2m-single') ?? null;
  return null;
}
