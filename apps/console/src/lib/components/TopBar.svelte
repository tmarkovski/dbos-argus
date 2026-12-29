<script lang="ts">
  import { goto } from "$app/navigation";
  import Moon from "@lucide/svelte/icons/moon";
  import Sun from "@lucide/svelte/icons/sun";
  import { onMount } from "svelte";
  import type { RunList } from "$lib/api";
  import { getConnectionIndicatorState } from "$lib/connection-diagnostics";
  import { connectionState } from "$lib/connection-state.svelte";
  import { overviewHref, runHref, runsHref } from "$lib/links";
  import { overviewRange } from "$lib/overview-range.svelte";
  import EyeLogo from "./EyeLogo.svelte";
  import GithubLink from "./GithubLink.svelte";
  import Glyph from "./Glyph.svelte";
  import SearchIcon from "./SearchIcon.svelte";

  let { pathname }: { pathname: string } = $props();

  const home = $derived(overviewHref(overviewRange.current));
  const NAV = $derived([
    { href: home, label: "Overview", on: (p: string) => p === "/" || p.startsWith("/now") },
    { href: "#/runs/", label: "Runs", on: (p: string) => p.startsWith("/runs") },
    { href: "#/workflows/", label: "Workflows", on: (p: string) => p.startsWith("/workflows") },
    { href: "#/queues/", label: "Queues", more: " and schedules", on: (p: string) => p.startsWith("/queues") },
  ]);

  let query = $state("");
  let searching = $state(false);

  /** An ID goes straight to its run, anything else to the list. */
  async function search(e: SubmitEvent) {
    e.preventDefault();
    const q = query.trim();
    if (!q || searching) return;
    searching = true;
    let target = runsHref({ q });
    try {
      const response = await fetch(`api/runs?${new URLSearchParams({ q })}`);
      if (response.ok) {
        const found = (await response.json()) as RunList;
        const runs = [found.unfinished, found.failed, found.finished].flatMap((s) => [
          ...s.runs,
          ...s.folds.flatMap((f) => f.runs),
        ]);
        if (runs.some((r) => r.workflow_id === q)) target = runHref(q);
      }
    } catch {
      // The list says what is wrong better than this field can.
    }
    searching = false;
    query = "";
    await goto(target);
  }

  const connection = $derived(getConnectionIndicatorState(connectionState));
  // No reading yet and no failure either: the first one is on its way.
  const connecting = $derived(connectionState.health === null && !connectionState.fetchError);

  let dark = $state(false);
  onMount(() => {
    dark = document.documentElement.classList.contains("dark");
  });

  function toggleTheme() {
    dark = !dark;
    document.documentElement.classList.toggle("dark", dark);
    try {
      localStorage.setItem("theme", dark ? "dark" : "light");
    } catch {
      // Storage can be unavailable, as in private mode. The choice lasts until reload.
    }
  }
</script>

<header
  class="border-line bg-panel flex flex-wrap items-center gap-x-5 border-b px-5 sm:px-8"
>
  <a
    href={home}
    class="flex h-14 items-center gap-2.5 text-[15px] font-semibold hover:no-underline"
  >
    <EyeLogo />Argus
  </a>
  <!-- On a phone the navigation gets a line of its own, under the logo. -->
  <nav
    aria-label="Main"
    class="-mx-3 flex min-w-0 overflow-x-auto max-md:order-1 max-md:w-[calc(100%+24px)] md:mx-0"
  >
    {#each NAV as item (item.label)}
      {@const on = item.on(pathname)}
      <a
        href={item.href}
        aria-current={on ? "page" : undefined}
        aria-label={item.label + (item.more ?? "")}
        class="flex h-11 items-center px-3 font-medium whitespace-nowrap -outline-offset-2 hover:no-underline md:h-14 {on
          ? 'text-ink shadow-[inset_0_-2px_0_var(--ink)]'
          : 'text-ink-2 hover:text-ink'}"
      >
        {item.label}{#if item.more}<span class="hidden whitespace-pre sm:inline">{item.more}</span>{/if}
      </a>
    {/each}
  </nav>
  <div class="flex min-w-0 flex-1 items-center justify-end gap-4">
    <!-- The list of runs has its own. -->
    {#if !/^\/runs\/?$/.test(pathname)}
      <form
        onsubmit={search}
        class="border-line-2 bg-canvas text-ink-3 focus-within:outline-brand flex h-9 min-w-0 flex-[0_1_280px] items-center gap-2 rounded-lg border px-2.5 focus-within:outline-2 focus-within:outline-offset-2 max-lg:hidden"
      >
        <SearchIcon />
        <input
          type="search"
          bind:value={query}
          disabled={searching}
          aria-label="Find a run"
          placeholder="Paste an ID or type a name"
          class="text-ink placeholder:text-ink-3 min-w-0 flex-1 bg-transparent text-[13px] outline-none"
        />
      </form>
    {/if}
    <button
      type="button"
      onclick={() => connectionState.open()}
      title="Connection details"
      class="text-ink-2 hover:text-ink flex h-9 items-center gap-2 text-[13px] whitespace-nowrap"
    >
      {#if connecting}
        <Glyph kind="wait" size={12} />Connecting
      {:else if connection === "connected"}
        <span class="bg-run size-2 rounded-full"></span>Live
      {:else if connection === "issues"}
        <Glyph kind="warn" size={12} />Schema mismatch
      {:else}
        <Glyph kind="fail" size={12} />Disconnected
      {/if}
    </button>
    <div class="-mr-2 flex flex-none items-center">
      <GithubLink />
      <button
        type="button"
        onclick={toggleTheme}
        title={dark ? "Switch to light mode" : "Switch to dark mode"}
        aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}
        class="text-ink-2 hover:text-ink flex size-9 items-center justify-center rounded-lg"
      >
        {#if dark}<Sun class="size-4" />{:else}<Moon class="size-4" />{/if}
      </button>
    </div>
  </div>
</header>
