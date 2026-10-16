<script lang="ts">
  import { app, type Slot } from '../state.svelte';
  import { addr, size } from '../../core/format';
  import { sampleHex, sampleName } from '../sample';
  import AppFooter from './AppFooter.svelte';
  import LoadError from './LoadError.svelte';
  import Icon from './Icon.svelte';

  let inputs: Record<'a' | 'b', HTMLInputElement | undefined> = { a: undefined, b: undefined };
  let over = $state<'a' | 'b' | null>(null);

  function drop(slot: 'a' | 'b', e: DragEvent) {
    e.preventDefault();
    over = null;
    const files = [...(e.dataTransfer?.files ?? [])];
    if (files.length >= 2) void app.openFiles(files);
    else if (files[0]) void app.load(slot, files[0]);
  }

  async function demo() {
    await Promise.all([app.load('a', sampleHex(1)), app.load('b', sampleHex(2))]);
  }
  const slots: Array<{ id: 'a' | 'b'; title: string; sub: string }> = [
    { id: 'a', title: 'A', sub: 'Original / older build' },
    { id: 'b', title: 'B', sub: 'Modified / newer build' },
  ];
</script>

<section class="setup">
  <div class="intro">
    <h1 class="mono">compare: choose A and B</h1>
    <p>Drop two files at once, or fill each slot. Differences are computed byte by byte and grouped into change regions.</p>
  </div>
  <div class="slots">
    {#each slots as s, i (s.id)}
      {@const doc = s.id === 'a' ? app.a : app.b}
      {@const fail = s.id === 'a' ? app.failA : app.failB}
      {@const loading = app.loading[s.id as Slot]}
      <div
        class="slot"
        class:over={over === s.id}
        class:filled={!!doc}
        data-drop-slot={s.id}
        role="region"
        aria-label="File {s.title}"
        ondragover={(e) => {
          e.preventDefault();
          over = s.id;
        }}
        ondragleave={() => (over = null)}
        ondrop={(e) => drop(s.id, e)}
      >
        <div class="tag {s.id}">{s.title}</div>
        {#if loading}
          <div class="center"><div class="spinner"></div><span>Parsing {loading}…</span></div>
        {:else if doc}
          <div class="doc">
            <div class="dname" title={doc.name}>{doc.name}</div>
            <dl>
              <dt>Data</dt><dd>{size(doc.image.size)}</dd>
              <dt>Range</dt><dd class="mono">{addr(doc.image.start)} – {addr(doc.image.end - 1)}</dd>
              <dt>Blocks</dt><dd>{doc.blocks.length}</dd>
              <dt>Status</dt><dd>{#if doc.errorCount}<span class="chip err">{doc.errorCount} error{doc.errorCount === 1 ? '' : 's'}</span>{:else if doc.warningCount}<span class="chip warn">{doc.warningCount} warning{doc.warningCount === 1 ? '' : 's'}</span>{:else}<span class="chip ok">valid</span>{/if}</dd>
            </dl>
            <div class="row">
              <button class="btn sm" onclick={() => inputs[s.id]?.click()}>Replace…</button>
              <button class="btn sm ghost" onclick={() => app.clear(s.id)}>Remove</button>
            </div>
          </div>
        {:else if fail}
          <LoadError failure={fail} compact onRetry={() => app.retryLenient(s.id)} onDismiss={() => app.clear(s.id)} />
        {:else}
          <button class="empty" onclick={() => inputs[s.id]?.click()}>
            <Icon name="open" size={26} />
            <b>Choose file {s.title}</b>
            <span>{s.sub} — or drop it here</span>
          </button>
        {/if}
        <input
          bind:this={inputs[s.id]}
          type="file"
          hidden
          accept=".hex,.ihex,.ihx,.h86,.srec,.s19,.s28,.s37,.mot,.txt"
          onchange={(e) => {
            const f = (e.currentTarget as HTMLInputElement).files?.[0];
            (e.currentTarget as HTMLInputElement).value = '';
            if (f) void app.load(s.id, f);
          }}
        />
      </div>
      {#if i === 0}
        <button class="swap btn icon" onclick={() => app.swap()} title="Swap A and B" aria-label="Swap A and B" disabled={!app.a && !app.b}><Icon name="swap" /></button>
      {/if}
    {/each}
  </div>
  <div class="foot">
    {#if app.comparing}
      <div class="center"><div class="spinner"></div><span>Comparing…</span></div>
    {:else if !app.a && !app.b}
      <span class="dim">Samples: <button class="link mono" onclick={demo}>{sampleName(1)} ↔ {sampleName(2)}</button></span>
    {/if}
  </div>
  <div class="footer"><AppFooter /></div>
</section>

<style>
  .setup {
    flex: 1;
    overflow: auto;
    display: flex;
    flex-direction: column;
    padding: 14px;
  }
  .intro {
    margin: 4px 0 14px;
  }
  h1 {
    margin: 0 0 4px;
    font-size: 13px;
    font-weight: 600;
    color: var(--text-dim);
  }
  .intro p {
    margin: 0;
    color: var(--text-dim);
  }
  .slots {
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    gap: 16px;
    align-items: stretch;
  }
  .slot {
    position: relative;
    min-height: 240px;
    display: flex;
    flex-direction: column;
    border-radius: var(--radius);
    border: 1px dashed var(--line-strong);
    background: var(--panel);
  }
  .slot.filled {
    border-style: solid;
    border-color: var(--line);
  }
  .slot.over {
    border-color: var(--accent);
    background: var(--accent-soft);
  }
  .tag {
    position: absolute;
    top: 10px;
    left: 10px;
    width: 20px;
    height: 20px;
    border-radius: var(--radius-sm);
    display: grid;
    place-items: center;
    font-size: 11px;
    font-weight: 700;
    color: var(--accent-ink);
  }
  .tag.a {
    background: var(--accent);
  }
  .tag.b {
    background: var(--accent-2);
  }
  .empty {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    border: none;
    background: none;
    color: var(--text-dim);
    border-radius: var(--radius);
  }
  .empty :global(svg) {
    color: var(--accent);
    margin-bottom: 4px;
  }
  .empty b {
    color: var(--text);
    font-size: 13.5px;
    font-weight: 600;
  }
  .empty span {
    font-size: 13px;
    color: var(--text-faint);
  }
  .doc {
    padding: 26px 22px 20px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    height: 100%;
  }
  .dname {
    font-weight: 600;
    font-size: 13.5px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  dl {
    display: grid;
    grid-template-columns: 70px 1fr;
    gap: 7px 10px;
    margin: 0;
    font-size: 13px;
  }
  dt {
    color: var(--text-faint);
  }
  dd {
    margin: 0;
  }
  .row {
    display: flex;
    gap: 6px;
    margin-top: auto;
  }
  .swap {
    align-self: center;
    width: 32px;
    height: 32px;
  }
  .center {
    margin: auto;
    display: flex;
    align-items: center;
    gap: 10px;
    color: var(--text-dim);
    padding: 20px;
  }
  .spinner {
    width: 18px;
    height: 18px;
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
  .foot {
    margin: 12px 0 0;
  }
  .footer {
    margin-top: auto;
    padding-top: 14px;
  }
  .dim {
    color: var(--text-faint);
    font-size: 12.5px;
  }
  .link {
    border: none;
    background: none;
    padding: 0;
    color: var(--accent);
    font-size: 12.5px;
    cursor: pointer;
  }
  .link:hover {
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  @media (max-width: 760px) {
    .slots {
      grid-template-columns: 1fr;
    }
    .swap {
      justify-self: center;
      transform: rotate(90deg);
    }
  }
</style>
