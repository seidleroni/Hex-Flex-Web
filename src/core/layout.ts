/**
 * Row layout for the hex grid.
 *
 * The address space is cut into aligned rows of `bytesPerRow`. A row is shown if
 * any of its addresses is defined in any of the images (one for View, two for
 * Compare — both sides share one layout so rows line up). Every stretch of one or
 * more completely empty rows collapses into a single gap row that reports the
 * exact undefined range. Partially defined rows show undefined cells in place.
 */
import type { MemoryImage } from './image';

export const BAND_DATA = 0;
export const BAND_GAP = 1;

export interface Band {
  kind: typeof BAND_DATA | typeof BAND_GAP;
  /** Global index of the band's first row. */
  row: number;
  /** Rows the band occupies (gap bands: 1). */
  rows: number;
  /** Data: address of the first row. Gap: first undefined address. */
  start: number;
  /** Data: end of the last row (exclusive). Gap: first defined address after the hole. */
  end: number;
}

export class Layout {
  readonly bands: Band[];
  readonly totalRows: number;
  readonly bytesPerRow: number;

  constructor(bands: Band[], bytesPerRow: number) {
    this.bands = bands;
    this.bytesPerRow = bytesPerRow;
    const last = bands[bands.length - 1];
    this.totalRows = last ? last.row + last.rows : 0;
  }

  /** Band index for a global row (clamped). */
  bandIndexAtRow(row: number): number {
    const b = this.bands;
    let lo = 0;
    let hi = b.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (b[mid].row <= row) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** Address of a data row, or -1 for a gap row / out of range. */
  rowAddress(row: number): number {
    if (row < 0 || row >= this.totalRows) return -1;
    const band = this.bands[this.bandIndexAtRow(row)];
    if (band.kind === BAND_GAP) return -1;
    return band.start + (row - band.row) * this.bytesPerRow;
  }

  /**
   * Row showing addr. Addresses inside a hole map to its gap row; addresses
   * before the first / after the last data map to the first / last row.
   */
  rowOfAddress(addr: number): { row: number; exact: boolean } {
    const b = this.bands;
    if (!b.length) return { row: 0, exact: false };
    if (addr < b[0].start) return { row: 0, exact: false };
    // A gap's exact hole can start mid-row (inside the previous data row), so gaps
    // are keyed by the row-aligned end of the preceding data band.
    const key = (i: number) => (b[i].kind === BAND_GAP ? b[i - 1].end : b[i].start);
    let lo = 0;
    let hi = b.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (key(mid) <= addr) lo = mid;
      else hi = mid - 1;
    }
    const band = b[lo];
    if (band.kind === BAND_GAP) return { row: band.row, exact: false };
    if (addr >= band.end) return { row: band.row + band.rows - 1, exact: false };
    return { row: band.row + Math.floor((addr - band.start) / this.bytesPerRow), exact: true };
  }
}

export function buildLayout(images: readonly MemoryImage[], bytesPerRow = 16): Layout {
  // Collect defined runs of all images, sorted by start.
  const runs: Array<{ s: number; e: number }> = [];
  for (const img of images) for (const r of img.runs()) runs.push({ s: r.start, e: r.start + r.bytes.length });
  if (images.length > 1) runs.sort((a, b) => a.s - b.s);

  const bands: Band[] = [];
  let row = 0;
  // Current data band in row units, plus the exact last-defined end for gap labels.
  let bandStartRow = -1;
  let bandEndRow = -1; // inclusive
  let definedEnd = -Infinity; // max exclusive end of defined data so far

  const closeBand = () => {
    if (bandStartRow < 0) return;
    const rows = bandEndRow - bandStartRow + 1;
    bands.push({ kind: BAND_DATA, row, rows, start: bandStartRow * bytesPerRow, end: (bandEndRow + 1) * bytesPerRow });
    row += rows;
  };

  for (const r of runs) {
    const r0 = Math.floor(r.s / bytesPerRow);
    const r1 = Math.floor((r.e - 1) / bytesPerRow);
    if (bandStartRow >= 0 && r0 <= bandEndRow + 1) {
      if (r1 > bandEndRow) bandEndRow = r1;
    } else {
      if (bandStartRow >= 0) {
        closeBand();
        bands.push({ kind: BAND_GAP, row, rows: 1, start: definedEnd, end: r.s });
        row += 1;
      }
      bandStartRow = r0;
      bandEndRow = r1;
    }
    if (r.e > definedEnd) definedEnd = r.e;
  }
  closeBand();
  return new Layout(bands, bytesPerRow);
}
