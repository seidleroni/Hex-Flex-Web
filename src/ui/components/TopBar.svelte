<script lang="ts">
  import { app } from '../state.svelte';
  import { emit } from '../bus';
  import Icon from './Icon.svelte';

  interface Props {
    onOpen: () => void;
  }
  let { onOpen }: Props = $props();

  let gotoText = $state('');
  const canGoto = $derived((app.mode === 'view' && !!app.view) || (app.mode === 'compare' && !!app.compare));
  const isDark = $derived(app.theme === 'dark' || (app.theme === 'system' && typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches));

  function submit(e: Event) {
    e.preventDefault();
    if (!gotoText.trim()) return;
    emit('goto', { expr: gotoText });
  }
</script>

<header class="top">
  <div class="brand">
    <svg class="logo" viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id="lg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#22d3ee" /><stop offset="1" stop-color="#a78bfa" /></linearGradient>
      </defs>
      <path d="M16 2.5 27.7 9.25v13.5L16 29.5 4.3 22.75V9.25z" fill="none" stroke="url(#lg)" stroke-width="2.4" stroke-linejoin="round" />
      <path d="M10.5 12.5c3 2.2 7.5 2.2 11 0M10.5 19.5c3-2.2 7.5-2.2 11 0" fill="none" stroke="url(#lg)" stroke-width="2.4" stroke-linecap="round" />
    </svg>
    <span class="name">Hex <b>Flex</b></span>
  </div>

  <div class="seg" role="group" aria-label="Mode">
    <button aria-pressed={app.mode === 'view'} onclick={() => app.switchMode('view')}>View</button>
    <button aria-pressed={app.mode === 'compare'} onclick={() => app.switchMode('compare')}>Compare</button>
  </div>

  <form class="goto" onsubmit={submit} class:disabled={!canGoto}>
    <Icon name="target" size={14} />
    <input
      id="goto"
      class="mono"
      placeholder="Go to address…"
      title="Accepts 0x08001000, 0800_1000, 8001000h, decimal #4096, sums like 0x08000000+0x200, and relative +0x40 / -16"
      bind:value={gotoText}
      disabled={!canGoto}
      autocomplete="off"
      spellcheck="false"
      aria-label="Go to address"
      onkeydown={(e) => {
        if (e.key === 'Escape') {
          gotoText = '';
          emit('focusGrid');
        }
      }}
    />
    <span class="kbd">Ctrl G</span>
  </form>

  <div class="actions">
    <button class="btn ghost open" onclick={onOpen} title="Open file (Ctrl+O)" aria-label="Open file"><Icon name="open" /> <span class="lbl">Open</span></button>
    <button class="btn ghost icon hide-sm" onclick={() => (app.paletteOpen = true)} title="Command palette (Ctrl+K)" aria-label="Command palette"><Icon name="command" /></button>
    <button class="btn ghost icon hide-sm" onclick={() => (app.helpOpen = true)} title="Keyboard shortcuts (?)" aria-label="Keyboard shortcuts"><Icon name="keyboard" /></button>
    <button class="btn ghost icon" onclick={() => app.toggleTheme()} title="Toggle theme" aria-label="Toggle theme">
      <Icon name={isDark ? 'sun' : 'moon'} />
    </button>
  </div>
</header>

<style>
  .top {
    flex: none;
    display: flex;
    align-items: center;
    gap: 16px;
    height: 52px;
    padding: 0 14px;
    border-bottom: 1px solid var(--line);
    background: var(--panel);
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 9px;
    min-width: 128px;
  }
  .logo {
    width: 26px;
    height: 26px;
  }
  .name {
    font-size: 16px;
    letter-spacing: -0.01em;
    font-weight: 500;
  }
  .name b {
    font-weight: 800;
    background: var(--grad);
    -webkit-background-clip: text;
    background-clip: text;
    color: transparent;
  }
  .goto {
    flex: 1;
    min-width: 0;
    max-width: 360px;
    display: flex;
    align-items: center;
    gap: 8px;
    height: 32px;
    padding: 0 8px 0 10px;
    border-radius: 8px;
    border: 1px solid var(--line-strong);
    background: var(--bg);
    color: var(--text-faint);
    transition: border-color 0.15s, box-shadow 0.15s;
  }
  .goto:focus-within {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
    color: var(--accent);
  }
  .goto.disabled input {
    cursor: not-allowed;
  }
  .goto input {
    flex: 1;
    min-width: 0;
    border: none;
    background: transparent;
    outline: none;
    font-size: 13px;
    color: var(--text);
  }
  .goto input::placeholder {
    color: var(--text-faint);
    font-family: var(--font-ui);
  }
  .actions {
    margin-left: auto;
    display: flex;
    gap: 2px;
  }
  @media (max-width: 760px) {
    .goto .kbd,
    .brand .name {
      display: none;
    }
    .brand {
      min-width: 0;
    }
    .top {
      gap: 8px;
    }
  }
  @media (max-width: 560px) {
    .actions .open .lbl,
    .actions .hide-sm {
      display: none;
    }
    .actions .open {
      width: 30px;
      padding: 0;
      justify-content: center;
    }
    .goto {
      max-width: none;
    }
    .top {
      padding: 0 8px;
    }
    .seg button {
      padding: 0 8px;
    }
  }
</style>
