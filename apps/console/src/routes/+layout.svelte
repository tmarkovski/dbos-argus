<script lang="ts">
  import "../app.css";
  import { page } from "$app/state";
  import { onMount } from "svelte";
  import { slide } from "svelte/transition";
  import {
    diagnosticsIssueSummary,
    getConnectionIndicatorState,
  } from "$lib/connection-diagnostics";
  import { connectionState } from "$lib/connection-state.svelte";
  import ConnectionSheet from "$lib/components/ConnectionSheet.svelte";
  import Glyph from "$lib/components/Glyph.svelte";
  import TopBar from "$lib/components/TopBar.svelte";
  import { routeUrl } from "$lib/route-url";

  let { children } = $props();

  const pathname = $derived(routeUrl(page.url).pathname);

  onMount(() => {
    connectionState.start();
    return () => connectionState.stop();
  });

  // Time for the socket to land its first health reading, or to fail for real, so
  // that a page load doesn't flash an alert.
  const ALERT_GRACE_MS = 2000;
  const connection = $derived(getConnectionIndicatorState(connectionState));
  let alerting = $state(false);
  $effect(() => {
    if (connection === "connected") {
      alerting = false;
      return;
    }
    const timer = setTimeout(() => (alerting = true), ALERT_GRACE_MS);
    return () => clearTimeout(timer);
  });
</script>

<TopBar {pathname} />

{#if alerting}
  {@const lost = connection === "disconnected"}
  <button
    type="button"
    onclick={() => connectionState.open()}
    transition:slide={{ duration: 200 }}
    class="block w-full -outline-offset-2 {lost ? 'bg-fail-soft' : 'bg-warn-soft'}"
  >
    <span class="mx-auto flex max-w-[1600px] items-center gap-3 px-5 py-3 text-left sm:px-8">
      <Glyph kind={lost ? "fail" : "warn"} />
      <span class="min-w-0 flex-1 truncate">
        {#if connectionState.serverLost}
          <span class="font-semibold">The Argus server doesn’t answer.</span>
          What you see here may be out of date.
        {:else if lost}
          <span class="font-semibold">Argus can’t reach the database.</span>
          {connectionState.fetchError ?? connectionState.health?.database_error ?? ""}
        {:else}
          <span class="font-semibold">The DBOS schema isn’t what Argus expects.</span>
          {diagnosticsIssueSummary(connectionState.diagnostics) ?? ""}
        {/if}
      </span>
      <span class="quiet-link flex-none font-medium">Details</span>
    </span>
  </button>
{/if}

{@render children()}

<ConnectionSheet />
