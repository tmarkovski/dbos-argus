<script lang="ts">
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import type { Live, RunDetail } from "$lib/api";
  import { clock } from "$lib/clock.svelte";
  import Loading from "$lib/components/Loading.svelte";
  import Page from "$lib/components/Page.svelte";
  import RunHead from "$lib/components/run/RunHead.svelte";
  import RunPane from "$lib/components/run/RunPane.svelte";
  import Timeline from "$lib/components/run/Timeline.svelte";
  import { buildFamily, criticalPath, descend, failedFirst } from "$lib/family";
  import { runHref, runsHref, type Selection } from "$lib/links";
  import { providePayloads } from "$lib/payloads.svelte";
  import { lanes, laneOf } from "$lib/queues";
  import { useChannel } from "$lib/realtime";
  import { routeUrl } from "$lib/route-url";
  import { facts, story } from "$lib/run-story";
  import { isQueued } from "$lib/runs";

  const id = $derived(page.params.id ?? "");
  const search = $derived(routeUrl(page.url).searchParams);
  const view = $derived(search.get("view") === "graph" ? "graph" : null);

  const channel = useChannel<RunDetail>("workflow", () => ({ id }));
  const detail = $derived(channel.data);
  providePayloads();

  const family = $derived(detail ? buildFamily(detail) : null);
  // Moving to another run of the same family needs no new answer.
  const root = $derived(family?.get(id) ?? null);
  const missing = $derived(channel.ready && !channel.stale && root === null);

  const waits = $derived(root !== null && isQueued(root.record.status));
  const liveChannel = useChannel<Live>("live", () => (waits ? {} : null));

  const now = $derived(clock.now);
  // Nothing moves any more once all of it is over.
  const over = $derived.by(() => {
    const runs = root ? descend(root) : [];
    return runs.some((r) => r.live) ? null : Math.max(...runs.map((r) => r.ended ?? r.created));
  });
  const moment = $derived(over ?? now);

  const path = $derived(root ? criticalPath(root, moment) : []);
  const lane = $derived(
    waits && root && liveChannel.data ? laneOf(lanes(liveChannel.data, now), root.record) : null,
  );
  const said = $derived(detail && root ? story(detail, root, path, now, lane) : null);

  const below = $derived(new Map(root ? descend(root).map((r) => [r.id, r]) : []));
  const picked = $derived.by((): Selection => {
    const run = below.get(search.get("run") ?? "");
    if (!run) {
      // What went wrong is what somebody came for, unless the run got over it.
      const origin = root && root.record.status !== "SUCCESS" ? failedFirst(root)[0] : null;
      return { run: origin?.id ?? id, step: null };
    }
    const step = search.get("step");
    return { run: run.id, step: step === null ? null : Number(step) };
  });
  const shown = $derived(below.get(picked.run) ?? root);
  let pointed = $state<Selection | null>(null);

  let pane = $state<HTMLElement | null>(null);
  async function select(to: Selection) {
    await goto(runHref(id, view, to), { replaceState: true, noScroll: true, keepFocus: true });
    // On a narrow screen it is below the timeline.
    if (pane && pane.getBoundingClientRect().top > window.innerHeight - 80) {
      pane.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }
  const at = $derived(search.has("run") ? picked : undefined);

  const title = $derived(root ? `${root.name}, ${id}` : id);
</script>

{#snippet views()}
  <div role="group" aria-label="View" class="bg-sunk flex w-fit rounded-[10px] p-[3px] text-[13px]">
    {#each [{ label: "Timeline", value: null }, { label: "Graph", value: "graph" }] as const as option (option.label)}
      <a
        href={runHref(id, option.value, at)}
        aria-current={view === option.value ? "true" : undefined}
        data-sveltekit-noscroll
        data-sveltekit-replacestate
        class="flex h-9 items-center rounded-[7px] px-3.5 font-medium whitespace-nowrap hover:no-underline {view ===
        option.value
          ? 'bg-panel text-ink shadow-[0_0_0_1px_var(--line-2)]'
          : 'text-ink-2 hover:text-ink'}">{option.label}</a
      >
    {/each}
  </div>
{/snippet}

<Page {title}>
  {#if detail && root && shown && said}
    <RunHead run={root} story={said} facts={facts(detail, root, now)} {views} />
    <div class="mt-[34px] flex flex-wrap gap-7">
      <div class="min-w-0 flex-[999_1_720px] max-[800px]:basis-full">
        {#key id}
          {#if view === "graph"}
            {#await import("$lib/components/run/Graph.svelte") then { default: Graph }}
              <Graph {detail} {root} now={moment} selected={picked} {select} />
            {:catch error}
              <Loading error={error.message} />
            {/await}
          {:else}
            <Timeline {detail} {root} {path} now={moment} selected={picked} {select} bind:pointed />
          {/if}
        {/key}
      </div>
      <aside
        bind:this={pane}
        aria-label="Selected run"
        class="bg-panel max-w-full min-w-0 flex-[1_1_320px] scroll-mt-5 self-start rounded-xl px-[22px] pt-5 pb-6 shadow-[0_0_0_1px_var(--line)] min-[1132px]:sticky min-[1132px]:top-5 min-[1132px]:max-h-[calc(100vh-40px)] min-[1132px]:overflow-y-auto"
      >
        <RunPane {detail} {root} run={shown} {now} selected={picked} {select} bind:pointed />
      </aside>
    </div>
  {:else if missing}
    <h1 class="text-[30px]/9 font-semibold tracking-[-.025em] sm:text-[34px]/10">No such run</h1>
    <p class="text-ink-2 mt-2.5 max-w-[640px] text-base/[25px]">
      This database has no run with the ID <span class="code text-ink text-sm wrap-anywhere">{id}</span>. DBOS may
      have removed it since, if the application limits how long runs are kept.
      <a href={runsHref({ q: id })} class="quiet-link">Search for it</a>
    </p>
  {:else}
    <Loading error={channel.error} />
  {/if}
</Page>
