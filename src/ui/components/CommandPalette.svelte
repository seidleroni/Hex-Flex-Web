<script lang="ts">
  import { onMount } from 'svelte';
  import { app } from '../state.svelte';
  import { emit } from '../bus';
  import { parseAddress, addr } from '../../core/format';
  import { sampleHex } from '../sample';
  import Icon from './Icon.svelte';

  interface Props {
    onOpen: () => void;
  }
  let { onOpen }: Props = $props();

  interface Cmd {
    id: string;
    label: string;
    hint?: string;
    when?: () => boolean;
    run: () => void;
  }

  let q = $state('');
  let idx = $state(0);
  let input: HTMLInputElement;

  const hasView = () => app.mode === 'view' && !!app.view;
  const hasCmp = () => app.mode === 'compare' && !!app.compare;
  const hasDoc = () => hasView() || hasCmp();

  const commands: Cmd[] = [
    { id: 'open', label: 'Open file…', hint: 'Ctrl O', run: () => onOpen() },
    { id: 'mode-view', label: 'Switch to View', when: () => app.mode !== 'view', run: () => app.switchMode('view') },
    { id: 'mode-cmp', label: 'Switch to Compare', when: () => app.mode !== 'compare', run: () => app.switchMode('compare') },
    { id: 'find', label: 'Find bytes or text…', hint: 'Ctrl F', when: hasView, run: () => emit('find', {}) },
    { id: 'region-next', label: 'Next change region', hint: 'N', when: hasCmp, run: () => emit('regionNext') },
    { id: 'region-prev', label: 'Previous change region', hint: 'Shift N', when: hasCmp, run: () => emit('regionPrev') },
    { id: 'swap', label: 'Swap A and B', when: hasCmp, run: () => app.swap() },
    { id: 'report', label: 'Download comparison report (Markdown)', when: hasCmp, run: () => document.querySelector<HTMLButtonElement>('button[title^="Download a Markdown summary"]')?.click() },
    { id: 'csv', label: 'Download change regions (CSV)', when: hasCmp, run: () => document.querySelector<HTMLButtonElement>('button[title="Download every change region as CSV"]')?.click() },
    { id: 'pad-on', label: 'Compare: treat missing bytes as 0xFF (erased flash)', when: () => hasCmp() && app.pad === null, run: () => app.setPad(0xff) },
    { id: 'pad-off', label: 'Compare: strict (missing ≠ 0xFF)', when: () => hasCmp() && app.pad !== null, run: () => app.setPad(null) },
    { id: 'select-block', label: 'Select current block', when: hasView, run: () => emit('selectBlock') },
    { id: 'copy-hex', label: 'Copy selection as hex', hint: 'Ctrl C', when: hasDoc, run: () => emit('copy', { format: 'hex' }) },
    { id: 'copy-c', label: 'Copy selection as C array', when: hasDoc, run: () => emit('copy', { format: 'c-array' }) },
    { id: 'copy-b64', label: 'Copy selection as Base64', when: hasDoc, run: () => emit('copy', { format: 'base64' }) },
    { id: 'export-bin', label: 'Export selection / block as .bin', when: hasView, run: () => emit('exportSel', { format: 'bin' }) },
    { id: 'export-hex', label: 'Export selection / block as .hex', when: hasView, run: () => emit('exportSel', { format: 'ihex' }) },
    { id: 'tab-blocks', label: 'Show blocks', when: hasView, run: () => emit('sidebar', { tab: 'blocks' }) },
    { id: 'tab-strings', label: 'Show strings', when: hasView, run: () => emit('sidebar', { tab: 'strings' }) },
    { id: 'tab-problems', label: 'Show problems', when: hasView, run: () => emit('sidebar', { tab: 'problems' }) },
    { id: 'colors', label: 'Toggle byte-class colours', run: () => app.setByteClasses(!app.byteClasses) },
    { id: 'entropy', label: 'Overview: colour by entropy', when: () => app.colorMode !== 'entropy', run: () => app.setColorMode('entropy') },
    { id: 'classmode', label: 'Overview: colour by byte class', when: () => app.colorMode !== 'class', run: () => app.setColorMode('class') },
    { id: 'theme', label: 'Toggle light / dark theme', run: () => app.toggleTheme() },
    { id: 'demo', label: 'Open demo image', run: () => void app.load('view', sampleHex(1)).then(() => (app.mode = 'view')) },
    {
      id: 'demo-cmp',
      label: 'Open demo comparison',
      run: () => {
        app.mode = 'compare';
        void Promise.all([app.load('a', sampleHex(1)), app.load('b', sampleHex(2))]);
      },
    },
    { id: 'help', label: 'Keyboard shortcuts', hint: '?', run: () => (app.helpOpen = true) },
  ];

  const results = $derived.by(() => {
    const t = q.trim().toLowerCase();
    const list: Cmd[] = [];
    const p = t ? parseAddress(t) : null;
    if (p && hasDoc()) {
      const label = p.kind === 'absolute' ? `Go to ${addr(p.value)}` : `Move ${p.delta >= 0 ? '+' : ''}${p.delta} bytes`;
      list.push({ id: 'goto', label, hint: 'Enter', run: () => emit('goto', { expr: q }) });
    }
    for (const c of commands) {
      if (c.when && !c.when()) continue;
      if (!t || fuzzy(c.label.toLowerCase(), t)) list.push(c);
    }
    if (t && hasView() && !p) list.push({ id: 'find-q', label: `Find “${q.trim()}”`, run: () => emit('find', { query: q.trim() }) });
    return list;
  });

  function fuzzy(s: string, t: string): boolean {
    let i = 0;
    for (const ch of s) if (ch === t[i]) i++;
    return i === t.length || s.includes(t);
  }

  function run(c: Cmd) {
    app.paletteOpen = false;
    queueMicrotask(c.run);
  }

  function key(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      idx = Math.min(results.length - 1, idx + 1);
      e.preventDefault();
    } else if (e.key === 'ArrowUp') {
      idx = Math.max(0, idx - 1);
      e.preventDefault();
    } else if (e.key === 'Enter') {
      const c = results[idx];
      if (c) run(c);
      e.preventDefault();
    } else if (e.key === 'Escape') {
      app.paletteOpen = false;
    }
  }

  $effect(() => {
    void q;
    idx = 0;
  });

  onMount(() => input.focus());
</script>

<div class="veil" role="presentation" onclick={() => (app.paletteOpen = false)}>
  <div class="pal" role="dialog" aria-label="Command palette" tabindex="-1" onclick={(e) => e.stopPropagation()} onkeydown={() => {}}>
    <div class="in">
      <Icon name="command" size={16} />
      <input bind:this={input} bind:value={q} onkeydown={key} placeholder="Type a command or an address…" aria-label="Command" spellcheck="false" autocomplete="off" />
    </div>
    <ul role="listbox">
      {#each results as c, i (c.id)}
        <li role="option" aria-selected={i === idx}>
          <button class:on={i === idx} onclick={() => run(c)} onmouseenter={() => (idx = i)}>
            <span>{c.label}</span>
            {#if c.hint}<span class="kbd">{c.hint}</span>{/if}
          </button>
        </li>
      {:else}
        <li class="none">No matching commands</li>
      {/each}
    </ul>
  </div>
</div>

<style>
  .veil {
    position: fixed;
    inset: 0;
    z-index: 80;
    display: flex;
    justify-content: center;
    align-items: flex-start;
    padding-top: 12vh;
    background: color-mix(in srgb, var(--bg) 50%, transparent);
    backdrop-filter: blur(3px);
  }
  .pal {
    width: min(620px, calc(100vw - 24px));
    border-radius: 14px;
    border: 1px solid var(--line-strong);
    background: var(--panel);
    box-shadow: var(--shadow);
    overflow: hidden;
    animation: pop 0.14s var(--ease);
  }
  .in {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 16px;
    border-bottom: 1px solid var(--line);
    color: var(--text-faint);
  }
  .in input {
    flex: 1;
    height: 50px;
    border: none;
    outline: none;
    background: transparent;
    font-size: 15px;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 6px;
    max-height: 50vh;
    overflow: auto;
  }
  li button {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    padding: 9px 12px;
    border: none;
    border-radius: 8px;
    background: none;
    text-align: left;
    font-size: 13.5px;
  }
  li button.on {
    background: var(--accent-soft);
    color: var(--text);
  }
  .none {
    padding: 14px;
    color: var(--text-faint);
    font-size: 13px;
  }
  @keyframes pop {
    from {
      opacity: 0;
      transform: translateY(-6px) scale(0.98);
    }
  }
</style>
