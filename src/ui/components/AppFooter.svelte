<script lang="ts">
  const build = __BUILD_NUMBER__ === 'dev' ? 'dev build' : `build ${__BUILD_NUMBER__}`;
</script>

<footer class="foot">
  <span>© 2025 Jon Seidmann</span>
  <a href="https://github.com/seidleroni/Hex-Flex-Web" target="_blank" rel="noopener" aria-label="View source code on GitHub">View on GitHub</a>
  <span class="mono" title="Commit {__COMMIT__}">v2 · {build} · {__COMMIT__.slice(0, 7)}</span>
</footer>

<style>
  .foot {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 18px;
    padding: 8px 0 0;
    border-top: 1px solid var(--line);
    font-size: 11.5px;
    color: var(--text-faint);
  }
  a {
    color: inherit;
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  a:hover {
    color: var(--text);
  }
  .mono {
    font-size: 11px;
  }
</style>
