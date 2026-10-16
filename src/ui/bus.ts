/** Tiny typed event bus for cross-component commands (goto, find, region nav…). */
export interface BusEvents {
  goto: { expr: string };
  find: { query?: string; mode?: 'hex' | 'text' };
  focusGrid: void;
  regionNext: void;
  regionPrev: void;
  copy: { format: import('./clip').CopyFormat };
  exportSel: { format: import('./clip').ExportFormat };
  selectBlock: void;
  sidebar: { tab: string };
}

const target = new EventTarget();

export function emit<K extends keyof BusEvents>(name: K, detail?: BusEvents[K]): void {
  target.dispatchEvent(new CustomEvent(name, { detail }));
}

export function on<K extends keyof BusEvents>(name: K, fn: (detail: BusEvents[K]) => void): () => void {
  const h = (e: Event) => fn((e as CustomEvent).detail);
  target.addEventListener(name, h);
  return () => target.removeEventListener(name, h);
}
