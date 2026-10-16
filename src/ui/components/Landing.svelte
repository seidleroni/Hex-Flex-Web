<script lang="ts">
  import { app } from '../state.svelte';
  import { sampleHex } from '../sample';
  import Icon from './Icon.svelte';
  import Ribbon from './Ribbon.svelte';
  import { parseIntelHex } from '../../core/ihex';
  import { computeBlocks } from '../../core/analyze';

  import { onMount } from 'svelte';
  import type { MemoryImage } from '../../core/image';
  import type { Block } from '../../core/analyze';

  // The hero ribbon is a real entropy map of the demo image, built right after first paint.
  let demo = $state.raw<MemoryImage | null>(null);
  let demoBlocks = $state.raw<Block[]>([]);
  onMount(() => {
    const t = setTimeout(() => {
      const img = parseIntelHex(sampleHex(1).bytes).image;
      demoBlocks = computeBlocks(img);
      demo = img;
    }, 30);
    return () => clearTimeout(t);
  });

  interface Props {
    onOpen: () => void;
  }
  let { onOpen }: Props = $props();

  // A decorative hex dump for the hero, generated once (deterministic).
  const rows = Array.from({ length: 14 }, (_, r) => {
    let x = (r + 1) * 2654435761;
    const bytes = Array.from({ length: 16 }, () => {
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      return (x >>> 0) & 0xff;
    });
    return { addr: (0x0800_0000 + r * 16).toString(16).toUpperCase().padStart(8, '0'), bytes };
  });
  const cls = (b: number) => (b === 0 ? 'z' : b === 0xff ? 'f' : b >= 0x20 && b < 0x7f ? 'p' : 'o');

  async function demoView() {
    await app.load('view', sampleHex(1));
  }
  async function demoCompare() {
    app.mode = 'compare';
    await Promise.all([app.load('a', sampleHex(1)), app.load('b', sampleHex(2))]);
  }
</script>

<section class="landing">
  <div class="hero">
    <div class="copy">
      <h1>See inside your <span class="grad">firmware</span>.</h1>
      <p class="lede">
        A fast, precise viewer and diff tool for Intel HEX and S-record images. Built for the moment you need to know
        exactly what is in a build — and what changed.
      </p>
      <div class="cta">
        <button class="btn primary big" onclick={onOpen}><Icon name="open" /> Open a file</button>
        <button class="btn big" onclick={() => app.switchMode('compare')}><Icon name="compare" /> Compare two files</button>
      </div>
      <div class="demo">
        No file handy?
        <button class="link" onclick={demoView}>Explore a demo image</button>
        or
        <button class="link" onclick={demoCompare}>diff two demo builds</button>.
      </div>
    </div>

    <div class="art" aria-hidden="true">
      <button class="hero-rib" onclick={demoView} title="Entropy map of the demo image — click to explore it">
        <span class="hero-rib-lbl">entropy map · demo image</span>
        {#if demo}
          <Ribbon blocks={demoBlocks} images={[demo]} mode="entropy" viewStart={-1} viewEnd={-1} onJump={() => {}} theme={app.theme} />
        {:else}
          <div style="height:37px"></div>
        {/if}
      </button>
      <div class="dump mono">
        {#each rows as r, i (i)}
          <div class="row" style="animation-delay:{i * 45}ms">
            <span class="a">{r.addr}</span>
            {#each r.bytes as b, k (k)}<span class="b {cls(b)}" class:g8={k === 8}>{b.toString(16).toUpperCase().padStart(2, '0')}</span>{/each}
          </div>
        {/each}
      </div>
      <div class="drop">
        <div class="drop-inner">
          <Icon name="download" size={22} />
          <div><b>Drop .hex / .srec files anywhere</b></div>
          <div class="sub">One file to inspect · two to compare · or paste HEX text</div>
        </div>
      </div>
    </div>
  </div>

  <div class="tiles">
    <div class="tile">
      <div class="ti"><Icon name="lock" /></div>
      <h2>Private by design</h2>
      <p>Files are parsed in a background thread in your browser. Nothing is uploaded — it even works offline.</p>
    </div>
    <div class="tile">
      <div class="ti"><Icon name="bolt" /></div>
      <h2>Fast at any size</h2>
      <p>Opens a 2 MB package in milliseconds and 100 MB+ images in about a second, with 60 fps scrolling.</p>
    </div>
    <div class="tile">
      <div class="ti"><Icon name="check" /></div>
      <h2>Exact</h2>
      <p>Strict record validation with line and column errors, cross-checked against intelhex, SRecord and objcopy.</p>
    </div>
    <div class="tile">
      <div class="ti"><Icon name="cpu" /></div>
      <h2>Firmware-aware</h2>
      <p>Blocks, strings, Cortex-M vector tables, STM32 CRC, byte-class colouring and region-level diffs.</p>
    </div>
  </div>
</section>

<style>
  .landing {
    flex: 1;
    overflow: auto;
    padding: 56px clamp(16px, 5vw, 72px) 40px;
    background:
      radial-gradient(1000px 500px at 85% -10%, color-mix(in srgb, var(--accent-2) 14%, transparent), transparent 60%),
      radial-gradient(800px 500px at -10% 20%, color-mix(in srgb, var(--accent) 10%, transparent), transparent 60%);
  }
  .hero {
    max-width: 1180px;
    margin: 0 auto;
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.05fr);
    gap: 56px;
    align-items: center;
  }
  h1 {
    margin: 0;
    font-size: clamp(34px, 4.6vw, 56px);
    line-height: 1.04;
    letter-spacing: -0.035em;
    font-weight: 800;
  }
  .grad {
    background: var(--grad);
    -webkit-background-clip: text;
    background-clip: text;
    color: transparent;
  }
  .lede {
    margin: 20px 0 28px;
    font-size: 17px;
    line-height: 1.6;
    color: var(--text-dim);
    max-width: 34em;
  }
  .cta {
    display: flex;
    gap: 10px;
    flex-wrap: wrap;
  }
  .btn.big {
    height: 42px;
    padding: 0 18px;
    font-size: 14.5px;
    border-radius: 9px;
  }
  .demo {
    margin-top: 18px;
    color: var(--text-faint);
    font-size: 13.5px;
  }
  .link {
    border: none;
    background: none;
    padding: 0;
    color: var(--accent);
    font-weight: 600;
    text-decoration: underline;
    text-decoration-color: color-mix(in srgb, var(--accent) 40%, transparent);
    text-underline-offset: 3px;
  }
  .art {
    position: relative;
    min-width: 0;
  }
  .hero-rib {
    display: block;
    width: 100%;
    margin: 0 0 12px;
    padding: 10px 12px 2px;
    border-radius: 12px;
    border: 1px solid var(--line);
    background: var(--bg-grid);
    text-align: left;
    animation: sweep 1.4s var(--ease) both;
  }
  .hero-rib :global(canvas) {
    pointer-events: none;
  }
  .hero-rib-lbl {
    display: block;
    margin-bottom: 6px;
    font-size: 10.5px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--text-faint);
  }
  @keyframes sweep {
    from {
      clip-path: inset(0 100% 0 0 round 12px);
    }
    to {
      clip-path: inset(0 0 0 0 round 12px);
    }
  }
  .dump {
    padding: 18px 20px;
    border-radius: 14px;
    border: 1px solid var(--line);
    background: var(--bg-grid);
    font-size: 12.5px;
    line-height: 1.75;
    box-shadow: var(--shadow);
    mask-image: linear-gradient(180deg, #000 55%, transparent);
    overflow: hidden;
    white-space: nowrap;
  }
  .row {
    animation: rise 0.6s var(--ease) both;
  }
  .a {
    color: var(--text-faint);
    margin-right: 14px;
  }
  .b {
    display: inline-block;
    width: 2.6ch;
    text-align: center;
  }
  .b.g8 {
    margin-left: 1ch;
  }
  .b.z {
    color: var(--b-zero);
  }
  .b.f {
    color: var(--b-ff);
  }
  .b.p {
    color: var(--b-ascii);
  }
  .b.o {
    color: var(--b-other);
  }
  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(6px);
    }
  }
  .drop {
    position: relative;
    margin: -46px 8% 0;
    padding: 4px;
    border-radius: 16px;
    background: var(--grad);
    box-shadow: var(--shadow);
  }
  .drop-inner {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    padding: 18px 16px;
    border-radius: 12px;
    background: var(--panel);
    text-align: center;
  }
  .drop-inner :global(svg) {
    color: var(--accent);
  }
  .sub {
    color: var(--text-dim);
    font-size: 12.5px;
  }
  .tiles {
    max-width: 1180px;
    margin: 72px auto 0;
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 14px;
  }
  .tile {
    padding: 18px;
    border-radius: 12px;
    border: 1px solid var(--line);
    background: color-mix(in srgb, var(--panel) 85%, transparent);
  }
  .ti {
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border-radius: 9px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .tile h2 {
    margin: 12px 0 6px;
    font-size: 14.5px;
  }
  .tile p {
    margin: 0;
    color: var(--text-dim);
    font-size: 13px;
    line-height: 1.55;
  }
  @media (max-width: 980px) {
    .hero {
      grid-template-columns: minmax(0, 1fr);
    }
    .tiles {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  @media (max-width: 560px) {
    .landing {
      padding-top: 28px;
    }
    .hero-rib {
      display: none;
    }
    .row:nth-child(n + 7) {
      display: none;
    }
    .dump {
      mask-image: none;
    }
    .drop {
      margin: 12px 0 0;
    }
    .tiles {
      grid-template-columns: 1fr;
    }
    .dump {
      font-size: 10px;
    }
  }
</style>
