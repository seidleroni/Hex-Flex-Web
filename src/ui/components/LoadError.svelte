<script lang="ts">
  import type { LoadFailure } from '../doc';
  import { sourceLine } from '../doc';
  import { size } from '../../core/format';
  import Icon from './Icon.svelte';

  interface Props {
    failure: LoadFailure;
    onRetry: () => void;
    onDismiss: () => void;
    compact?: boolean;
  }
  let { failure, onRetry, onDismiss, compact = false }: Props = $props();

  const d = $derived(failure.error);
  const src = $derived(d.line ? sourceLine(failure.raw, d.line) : null);
  const recoverable = $derived(!['binary', 'not-hex'].includes(d.code));
</script>

<div class="err-wrap" class:compact>
  <div class="card" role="alert">
    <div class="icon"><Icon name="alert" size={22} /></div>
    <h2>{failure.name} could not be opened</h2>
    <p class="meta">{size(failure.fileSize)}{d.line ? ` · line ${d.line}${d.column ? `, column ${d.column}` : ''}` : ''}</p>
    <p class="msg">{d.message}</p>
    {#if src !== null}
      <pre class="src mono"><span class="ln">{d.line}</span>{#if d.column}{src.slice(0, d.column - 1)}<mark>{src.slice(d.column - 1, d.column - 1 + (d.span ?? 1)) || ' '}</mark>{src.slice(d.column - 1 + (d.span ?? 1))}{:else}{src}{/if}</pre>
    {/if}
    <div class="actions">
      {#if recoverable}
        <button class="btn primary" onclick={onRetry}>Open anyway (lenient)</button>
      {/if}
      <button class="btn" onclick={onDismiss}>{recoverable ? 'Cancel' : 'OK'}</button>
    </div>
    {#if recoverable}
      <p class="hint">Lenient mode skips malformed records, keeps data from records with bad checksums, and lists every problem it finds.</p>
    {/if}
  </div>
</div>

<style>
  .err-wrap {
    flex: 1;
    display: grid;
    place-items: center;
    padding: 24px;
    overflow: auto;
  }
  .err-wrap.compact {
    padding: 0;
  }
  .card {
    width: min(680px, 100%);
    padding: 26px 28px;
    border-radius: 14px;
    border: 1px solid var(--line);
    border-top: 3px solid var(--err);
    background: var(--panel);
    box-shadow: var(--shadow);
  }
  .compact .card {
    box-shadow: none;
    padding: 18px;
  }
  .icon {
    color: var(--err);
  }
  h2 {
    margin: 8px 0 2px;
    font-size: 18px;
    overflow-wrap: anywhere;
  }
  .meta {
    margin: 0;
    color: var(--text-faint);
    font-size: 12.5px;
  }
  .msg {
    margin: 14px 0;
    font-size: 14.5px;
  }
  .src {
    margin: 0 0 16px;
    padding: 10px 12px;
    border-radius: 8px;
    background: var(--bg-grid);
    border: 1px solid var(--line);
    overflow-x: auto;
    font-size: 12.5px;
    white-space: pre;
  }
  .ln {
    color: var(--text-faint);
    margin-right: 14px;
    user-select: none;
  }
  mark {
    background: color-mix(in srgb, var(--err) 30%, transparent);
    color: var(--text);
    outline: 1px solid var(--err);
    border-radius: 2px;
  }
  .actions {
    display: flex;
    gap: 8px;
  }
  .hint {
    margin: 12px 0 0;
    font-size: 12px;
    color: var(--text-faint);
  }
</style>
