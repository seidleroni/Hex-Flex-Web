<script lang="ts">
  import { app } from '../state.svelte';

  const groups: Array<{ title: string; keys: Array<[string, string]> }> = [
    {
      title: 'Anywhere',
      keys: [
        ['Ctrl K', 'Command palette'],
        ['Ctrl O', 'Open file(s)'],
        ['Ctrl G', 'Go to address'],
        ['Ctrl F', 'Find bytes / text'],
        ['?', 'This help'],
      ],
    },
    {
      title: 'Hex grid',
      keys: [
        ['← → ↑ ↓', 'Move cursor'],
        ['Shift + move', 'Extend selection'],
        ['PgUp / PgDn', 'Page'],
        ['Home / End', 'Row start / end'],
        ['Ctrl Home / End', 'First / last byte'],
        ['Ctrl C', 'Copy as hex'],
        ['Ctrl Shift C', 'Copy as text'],
        ['F3 / Shift F3', 'Next / previous match'],
        ['Esc', 'Clear selection'],
        ['Shift + wheel', 'Scroll faster'],
      ],
    },
    {
      title: 'Compare',
      keys: [
        ['N / Shift N', 'Next / previous change region'],
        ['Tab', 'Switch cursor between A and B'],
      ],
    },
  ];
</script>

<div class="veil" role="presentation" onclick={() => (app.helpOpen = false)}>
  <div class="dialog" role="dialog" aria-label="Keyboard shortcuts" tabindex="-1" onclick={(e) => e.stopPropagation()} onkeydown={() => {}}>
    <h2>Keyboard shortcuts</h2>
    <div class="cols">
      {#each groups as g (g.title)}
        <div>
          <div class="section-title">{g.title}</div>
          <dl>
            {#each g.keys as [k, d] (k)}
              <dt>{#each k.split(' ') as part, i (i)}<span class="kbd">{part}</span>{/each}</dt>
              <dd>{d}</dd>
            {/each}
          </dl>
        </div>
      {/each}
    </div>
    <p class="foot">Address input accepts <code>0x08001000</code>, <code>0800_1000</code>, <code>8001000h</code>, decimal <code>#4096</code>, sums like <code>0x08000000+0x200</code> and relative moves <code>+0x40</code> / <code>-16</code>.</p>
  </div>
</div>

<style>
  .veil {
    position: fixed;
    inset: 0;
    z-index: 70;
    display: grid;
    place-items: center;
    background: color-mix(in srgb, var(--bg) 60%, transparent);
    backdrop-filter: blur(4px);
  }
  .dialog {
    width: min(860px, calc(100vw - 32px));
    max-height: calc(100vh - 64px);
    overflow: auto;
    padding: 24px 28px;
    border-radius: 14px;
    border: 1px solid var(--line-strong);
    background: var(--panel);
    box-shadow: var(--shadow);
  }
  h2 {
    margin: 0 0 16px;
    font-size: 18px;
  }
  .cols {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: 24px;
  }
  dl {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 7px 12px;
    margin: 10px 0 0;
    font-size: 13px;
  }
  dt {
    display: flex;
    gap: 3px;
    white-space: nowrap;
  }
  dd {
    margin: 0;
    color: var(--text-dim);
  }
  .foot {
    margin: 20px 0 0;
    font-size: 12.5px;
    color: var(--text-faint);
    line-height: 1.7;
  }
  code {
    font-family: var(--font-mono);
    font-size: 12px;
    padding: 1px 5px;
    border-radius: 4px;
    background: var(--panel-3);
    color: var(--text);
  }
</style>
