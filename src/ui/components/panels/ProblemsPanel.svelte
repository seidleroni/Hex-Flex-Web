<script lang="ts">
  import type { Doc } from '../../doc';
  import { sourceLine } from '../../doc';
  import { addr } from '../../../core/format';
  import Icon from '../Icon.svelte';
  import { app } from '../../state.svelte';

  interface Props {
    doc: Doc;
    onGoto: (a: number) => void;
    slot?: 'view' | 'a' | 'b';
  }
  let { doc, onGoto, slot = 'view' }: Props = $props();
</script>

<div class="panel">
  {#if !doc.diagnostics.length}
    <div class="clean">
      <div class="ok"><Icon name="check" size={22} /></div>
      <div><b>No problems found.</b></div>
      <div class="dim">
        Every record passed checksum and structure validation{doc.sawEof ? ' and the file ends with an end-of-file record' : ''}.
      </div>
    </div>
  {:else}
    <ul class="list">
      {#each doc.diagnostics as d, i (i)}
        {@const raw = app.raws[doc.id] ?? doc.raw}
        {@const src = d.line && raw.length ? sourceLine(raw, d.line) : null}
        <li class={d.severity}>
          <div class="msg">
            <span class="sev">{d.severity}</span>
            {#if d.line}<span class="loc mono">L{d.line}{d.column ? `:${d.column}` : ''}</span>{/if}
          </div>
          <div class="text">{d.message}</div>
          {#if src !== null}
            <pre class="src mono">{#if d.column}{src.slice(0, d.column - 1)}<mark>{src.slice(d.column - 1, d.column - 1 + (d.span ?? 1))}</mark>{src.slice(d.column - 1 + (d.span ?? 1))}{:else}{src}{/if}</pre>
          {/if}
          {#if d.code === 'after-eof' && doc.ignoredRecordLines > 0}
            <button class="btn sm primary" onclick={() => app.includeAfterEof(slot)}>Include the rest of the file</button>
          {/if}
          {#if d.address !== undefined}
            <button class="btn sm" onclick={() => onGoto(d.address!)}><Icon name="target" size={13} /> {addr(d.address)}</button>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .panel {
    padding: 10px 10px 20px;
  }
  .clean {
    padding: 28px 12px;
    text-align: center;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
  }
  .ok {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    background: color-mix(in srgb, var(--ok) 15%, transparent);
    color: var(--ok);
  }
  .dim {
    color: var(--text-faint);
    font-size: 12.5px;
    line-height: 1.55;
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  li {
    padding: 9px 10px;
    border-radius: 8px;
    border: 1px solid var(--line);
    border-left: 3px solid var(--info);
    background: var(--panel-2);
    font-size: 12.5px;
  }
  li.error {
    border-left-color: var(--err);
  }
  li.warning {
    border-left-color: var(--warn);
  }
  .msg {
    display: flex;
    gap: 8px;
    align-items: center;
    margin-bottom: 3px;
  }
  .sev {
    font-size: 10.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--info);
  }
  .error .sev {
    color: var(--err);
  }
  .warning .sev {
    color: var(--warn);
  }
  .loc {
    color: var(--text-faint);
    font-size: 11.5px;
  }
  .text {
    line-height: 1.5;
  }
  .src {
    margin: 6px 0 0;
    padding: 5px 7px;
    border-radius: 5px;
    background: var(--bg-grid);
    font-size: 11.5px;
    overflow-x: auto;
    white-space: pre;
    color: var(--text-dim);
  }
  mark {
    background: color-mix(in srgb, var(--err) 30%, transparent);
    color: var(--text);
    border-radius: 2px;
    outline: 1px solid var(--err);
  }
  li .btn {
    margin-top: 7px;
  }
</style>
