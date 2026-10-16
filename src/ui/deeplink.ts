/**
 * URL-hash deep links: #a=08001234&s=08001234-08001300. Files themselves can't be
 * linked (they never leave the machine), but a link restores the position once the
 * same file is opened — handy in tickets ("look at #a=0801A3F0").
 */
import type { Selection } from './grid/engine';

let timer = 0;

export function readHash(): { addr: number | null; sel: Selection | null } {
  const p = new URLSearchParams(location.hash.slice(1));
  const a = p.get('a');
  const s = p.get('s');
  const addr = a && /^[0-9a-f]{1,12}$/i.test(a) ? parseInt(a, 16) : null;
  let sel: Selection | null = null;
  const m = s?.match(/^([0-9a-f]{1,12})-([0-9a-f]{1,12})$/i);
  if (m) sel = { anchor: parseInt(m[1], 16), head: parseInt(m[2], 16) };
  return { addr, sel };
}

export function writeHash(state: { addr: number; sel: Selection | null }): void {
  clearTimeout(timer);
  timer = window.setTimeout(() => {
    const p = new URLSearchParams();
    p.set('a', state.addr.toString(16).toUpperCase());
    if (state.sel && state.sel.anchor !== state.sel.head) {
      const lo = Math.min(state.sel.anchor, state.sel.head);
      const hi = Math.max(state.sel.anchor, state.sel.head);
      p.set('s', `${lo.toString(16).toUpperCase()}-${hi.toString(16).toUpperCase()}`);
    }
    history.replaceState(null, '', '#' + p.toString());
  }, 250);
}
