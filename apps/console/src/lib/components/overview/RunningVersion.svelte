<script lang="ts">
  // `storefront, running 1.45.0 since 09:16`, above a headline.
  import type { Live } from "$lib/api";
  import { clock } from "$lib/clock.svelte";
  import { runningNow } from "$lib/overview";

  let { live }: { live: Live } = $props();

  const running = $derived(runningNow(live, clock.now));
</script>

<p class="text-ink-2 mb-3 min-h-5 text-[13px]">
  {#if running?.version}
    {running.apps ? `${running.apps}, running` : "Running"}
    <span class="code">{running.version.version}</span>
    {running.since}
  {:else if running}
    {running.apps}
  {/if}
</p>
