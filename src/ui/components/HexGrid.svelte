<script lang="ts">
  import { onMount } from 'svelte';
  import { HexGrid, type Column, type GridCallbacks, type GridSource } from '../grid/engine';

  interface Props {
    source: GridSource | null;
    columns: Column[];
    byteClasses?: boolean;
    callbacks: GridCallbacks;
    /** Receives the engine once mounted. */
    ready?: (grid: HexGrid) => void;
  }
  let { source, columns, byteClasses = true, callbacks, ready }: Props = $props();

  let host: HTMLDivElement;
  let grid: HexGrid | null = $state.raw(null);

  onMount(() => {
    const g = new HexGrid(host, callbacks);
    grid = g;
    ready?.(g);
    return () => g.destroy();
  });

  $effect(() => {
    grid?.setColumns(columns);
  });
  // Same images with a new layout (e.g. 16 → 8 bytes per row on resize): keep the cursor in view.
  let prevImages: unknown[] = [];
  $effect(() => {
    if (!grid) return;
    const same = !!source && source.images.length === prevImages.length && source.images.every((im, i) => im === prevImages[i]);
    prevImages = source ? [...source.images] : [];
    const cursor = grid.getCursor();
    grid.setSource(source, same);
    if (same && cursor >= 0) grid.reveal(cursor, 'center');
  });
  $effect(() => {
    grid?.setOptions({ byteClasses });
  });
</script>

<div class="grid-host" bind:this={host}></div>

<style>
  .grid-host {
    height: 100%;
    min-width: 0;
    min-height: 0;
  }
</style>
