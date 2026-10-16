<script lang="ts">
  import { app } from '../state.svelte';
  import Icon from './Icon.svelte';
  const icons = { info: 'info', ok: 'check', warn: 'alert', err: 'alert' } as const;
</script>

<div class="toasts" aria-live="polite">
  {#each app.toasts as t (t.id)}
    <div class="toast {t.kind}" data-testid="toast" role={t.kind === 'err' ? 'alert' : 'status'}>
      <Icon name={icons[t.kind]} size={15} />
      <span>{t.text}</span>
      {#if t.action}<button class="btn sm" onclick={t.action.run}>{t.action.label}</button>{/if}
      <button class="x" aria-label="Dismiss" onclick={() => (app.toasts = app.toasts.filter((x) => x.id !== t.id))}><Icon name="x" size={13} /></button>
    </div>
  {/each}
</div>

<style>
  .toasts {
    position: fixed;
    right: 16px;
    bottom: 38px;
    align-items: flex-end;
    z-index: 60;
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-width: min(400px, calc(100vw - 32px));
  }
  .toast {
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 9px 10px 9px 12px;
    border-radius: 10px;
    border: 1px solid var(--line-strong);
    background: var(--panel);
    box-shadow: var(--shadow);
    font-size: 13px;
    animation: in 0.2s var(--ease);
  }
  .toast :global(svg:first-child) {
    flex: none;
    color: var(--info);
  }
  .toast.ok :global(svg:first-child) {
    color: var(--ok);
  }
  .toast.warn :global(svg:first-child) {
    color: var(--warn);
  }
  .toast.err :global(svg:first-child) {
    color: var(--err);
  }
  .toast span {
    flex: 1;
  }
  .x {
    border: none;
    background: none;
    color: var(--text-faint);
    padding: 2px;
    display: grid;
  }
  @keyframes in {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
  }
</style>
