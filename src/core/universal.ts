/** micro:bit Universal Hex helpers (kept apart from the parser so the UI can use them cheaply). */

/** Human name for a Universal Hex board ID (0x9900/0x9901 V1, 0x9903+ V2). */
export function universalBoardName(id: number): string {
  if (id === 0x9900 || id === 0x9901) return 'micro:bit V1';
  if (id >= 0x9903 && id <= 0x99ff) return 'micro:bit V2';
  return 'board';
}
