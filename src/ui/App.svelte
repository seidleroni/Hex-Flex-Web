<script lang="ts">
  import { onMount } from 'svelte';
  import { app } from './state.svelte';
  import { emit } from './bus';
  import { warmUp } from './engine';
  import TopBar from './components/TopBar.svelte';
  import Landing from './components/Landing.svelte';
  import ViewScreen from './components/ViewScreen.svelte';
  import CompareScreen from './components/CompareScreen.svelte';
  import CompareSetup from './components/CompareSetup.svelte';
  import Toasts from './components/Toasts.svelte';
  import CommandPalette from './components/CommandPalette.svelte';
  import HelpOverlay from './components/HelpOverlay.svelte';
  import LoadError from './components/LoadError.svelte';

  let dragDepth = $state(0);
  let fileInput: HTMLInputElement;

  const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');

  function onDragEnter(e: DragEvent) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
  }
  function onDragLeave(e: DragEvent) {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
  }
  function onDragOver(e: DragEvent) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = 'copy';
  }
  function onDrop(e: DragEvent) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    // Drop targets inside screens handle slot-specific drops themselves.
    if ((e.target as HTMLElement).closest?.('[data-drop-slot]')) return;
    void app.openFiles([...e.dataTransfer!.files]);
  }

  function onKey(e: KeyboardEvent) {
    const ctrl = e.ctrlKey || e.metaKey;
    const inField = (e.target as HTMLElement)?.matches?.('input, textarea, select');
    if (ctrl && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      app.paletteOpen = !app.paletteOpen;
    } else if (ctrl && e.key.toLowerCase() === 'o') {
      e.preventDefault();
      fileInput.click();
    } else if (ctrl && e.key.toLowerCase() === 'g') {
      e.preventDefault();
      document.querySelector<HTMLInputElement>('#goto')?.focus();
    } else if (ctrl && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      emit('find', {});
    } else if (!inField && e.key === '?' && !ctrl) {
      app.helpOpen = !app.helpOpen;
    } else if (e.key === 'Escape' && (app.paletteOpen || app.helpOpen)) {
      app.paletteOpen = false;
      app.helpOpen = false;
    }
  }

  // Paste HEX text anywhere (outside inputs) to open it.
  function onPaste(e: ClipboardEvent) {
    if ((e.target as HTMLElement)?.matches?.('input, textarea')) return;
    const text = e.clipboardData?.getData('text') ?? '';
    if (/^\s*(:[0-9A-Fa-f]{10}|S[0-9][0-9A-Fa-f]{6})/.test(text)) {
      e.preventDefault();
      const slot = app.mode === 'view' ? 'view' : !app.a ? 'a' : 'b';
      void app.load(slot, { name: 'pasted.hex', bytes: new TextEncoder().encode(text) });
    }
  }

  onMount(() => {
    app.setTheme(app.theme);
    warmUp();
    // Files opened via the PWA file handler (installed app, "Open with").
    const lq = (window as unknown as { launchQueue?: { setConsumer(fn: (p: { files: FileSystemFileHandle[] }) => void): void } }).launchQueue;
    lq?.setConsumer(async (params) => {
      const files = await Promise.all(params.files.map((h) => h.getFile()));
      void app.openFiles(files);
    });
  });
</script>

<svelte:window ondragenter={onDragEnter} ondragleave={onDragLeave} ondragover={onDragOver} ondrop={onDrop} onkeydown={onKey} onpaste={onPaste} />

<input
  bind:this={fileInput}
  type="file"
  multiple
  accept=".hex,.ihex,.ihx,.h86,.srec,.s19,.s28,.s37,.mot,.txt"
  hidden
  onchange={(e) => {
    const files = [...((e.currentTarget as HTMLInputElement).files ?? [])];
    (e.currentTarget as HTMLInputElement).value = '';
    void app.openFiles(files);
  }}
/>

<div class="shell">
  <TopBar onOpen={() => fileInput.click()} />
  <main>
    {#if app.mode === 'view'}
      {#if app.view}
        <ViewScreen doc={app.view} />
      {:else if app.viewFail}
        <LoadError failure={app.viewFail} onRetry={() => app.retryLenient('view')} onDismiss={() => app.clear('view')} />
      {:else if app.loading.view}
        <div class="loading"><div class="spinner"></div><span>Parsing <b>{app.loading.view}</b>…</span></div>
      {:else}
        <Landing onOpen={() => fileInput.click()} />
      {/if}
    {:else if app.a && app.b && app.compare}
      <CompareScreen a={app.a} b={app.b} result={app.compare} />
    {:else}
      <CompareSetup />
    {/if}
  </main>
</div>

{#if dragDepth > 0}
  <div class="drop-veil" aria-hidden="true">
    <div class="drop-card">
      <div class="drop-icon">⬡</div>
      <div class="drop-title">Drop to open</div>
      <div class="drop-sub">One file to view · two files to compare</div>
    </div>
  </div>
{/if}

{#if app.paletteOpen}
  <CommandPalette onOpen={() => fileInput.click()} />
{/if}
{#if app.helpOpen}
  <HelpOverlay />
{/if}
<Toasts />

<style>
  .shell {
    display: flex;
    flex-direction: column;
    height: 100%;
  }
  main {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .loading {
    margin: auto;
    display: flex;
    align-items: center;
    gap: 14px;
    color: var(--text-dim);
  }
  .spinner {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    border: 2.5px solid var(--line-strong);
    border-top-color: var(--accent);
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  .drop-veil {
    position: fixed;
    inset: 0;
    z-index: 50;
    display: grid;
    place-items: center;
    background: color-mix(in srgb, var(--bg) 70%, transparent);
    backdrop-filter: blur(6px);
    pointer-events: none;
    animation: fade 0.15s var(--ease);
  }
  .drop-card {
    padding: 44px 64px;
    border-radius: 20px;
    border: 2px dashed var(--accent);
    background: var(--panel);
    text-align: center;
    box-shadow: 0 0 0 8px var(--accent-soft), var(--shadow);
  }
  .drop-icon {
    font-size: 44px;
    line-height: 1;
    background: var(--grad);
    -webkit-background-clip: text;
    background-clip: text;
    color: transparent;
  }
  .drop-title {
    margin-top: 10px;
    font-size: 20px;
    font-weight: 700;
  }
  .drop-sub {
    color: var(--text-dim);
    margin-top: 4px;
  }
  @keyframes fade {
    from {
      opacity: 0;
    }
  }
</style>
