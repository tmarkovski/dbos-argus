<script lang="ts">
  // Every run side by side: how long it waited, and what else its time went on.
  import { goto } from "$app/navigation";
  import type { WorkflowPage } from "$lib/api";
  import { startedAt } from "$lib/field";
  import { clock, count, duration, shortVersion } from "$lib/format";
  import { runHref, runsHref } from "$lib/links";
  import { isRunning, statusWord } from "$lib/runs";
  import { bandOf, belowTheLine, columnAt, columns, columnTicks, columnTimes, deployLines, spentOn, waitWord } from "$lib/workflow-plots";
  import { mostlyQueuedFor } from "$lib/workflow-story";
  import PlotTooltip from "../PlotTooltip.svelte";

  let { page }: { page: WorkflowPage } = $props();

  let width = $state(0);
  // Something to draw before the first measurement, at about the right shape.
  const across = $derived(width || 1000);
  const plot = $derived(columns(page, across));
  const times = $derived(columnTimes(plot, page, across));
  const ticks = $derived(columnTicks(plot, page, across));
  const deploys = $derived(deployLines(plot, page, across));
  const waiting = $derived(waitWord(page.steps));
  const queuedFor = $derived(mostlyQueuedFor(plot.runs));
  const all = $derived(Math.max(page.stats.started, page.runs.length));

  let hot = $state<number | null>(null);
  $effect(() => {
    void [page.name, page.range];
    hot = null;
  });
  const run = $derived(hot === null ? undefined : plot.runs[hot]);
  const band = $derived(hot === null ? null : bandOf(hot, plot.runs.length, across));

  // A finger has no hover: the first tap shows a run, the second opens it.
  let justShown = false;
  function point(e: PointerEvent & { currentTarget: HTMLElement }) {
    const box = e.currentTarget.getBoundingClientRect();
    const found = columnAt(e.clientX - box.left, plot.runs.length, box.width);
    if (e.type === "pointerdown") justShown = e.pointerType === "touch" && found !== hot;
    hot = found;
  }
  function open() {
    if (!justShown && run) void goto(runHref(run.workflow_id));
  }
</script>

{#snippet key(color: string, label: string, code: string | null = null)}
  <span class="flex items-center gap-[7px]">
    <svg width="10" height="12" viewBox="0 0 10 12" aria-hidden="true">
      <rect width="10" height="12" rx="2" fill={color} />
    </svg>
    <span>{label}{#if code !== null}{" "}<span class="code text-xs">{code}</span>{/if}</span>
  </span>
{/snippet}

<section aria-labelledby="each">
  <div class="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
    <h2 id="each" class="text-[15px] font-semibold">
      {plot.runs.length < all ? `The last ${count(plot.runs.length)} of ${count(all)} runs` : "Every run"}, one
      column each
      <a
        href={runsHref({ name: page.name, range: page.range })}
        class="quiet-link text-ink-2 ml-3 text-[13px] font-normal whitespace-nowrap">Show them as a list</a
      >
    </h2>
    <div class="text-ink-2 flex flex-wrap gap-x-5 gap-y-1 text-[13px]">
      {#if plot.paths.wait}{@render key("var(--bar-3)", waiting)}{/if}
      {#if plot.paths.work}{@render key("var(--bar)", "Working")}{/if}
      {#if plot.paths.queued}
        {@render key("var(--bar-2)", queuedFor === null ? "Queued" : "Queued for", queuedFor)}
      {/if}
      {#if plot.paths.failed}{@render key("var(--fail)", "Failed")}{/if}
      {#if plot.paths.running}{@render key("var(--run)", "Still running")}{/if}
      {#if plot.longestCut !== null}
        <span class="flex items-center gap-[7px]">
          <svg width="10" height="12" viewBox="0 0 10 12" aria-hidden="true">
            <path d="M0 2a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v1H0zM0 5h10v2H0zM0 9h10v3H0z" fill="var(--bar)" />
          </svg>
          Cut off, up to {duration(plot.longestCut)}
        </span>
      {/if}
    </div>
  </div>

  <div class="relative mt-[34px] ml-14" style:height="{plot.height}px" bind:clientWidth={width}>
    {#each plot.grid as line (line.y)}
      <span class="border-line absolute inset-x-0 border-t" style:top="{line.y}px"></span>
      <span
        class="text-ink-3 absolute -left-14 w-12 -translate-y-1/2 text-right text-xs tabular-nums"
        style:top="{line.y}px">{line.label}</span
      >
    {/each}

    <!-- The list of runs has everything that is in here, for whoever can't point. -->
    <div
      role="presentation"
      class="absolute inset-x-0 -top-5 bottom-0 {run ? 'cursor-pointer' : ''}"
      onpointermove={point}
      onpointerdown={point}
      onpointerleave={(e) => e.pointerType === "mouse" && (hot = null)}
      onclick={open}
    >
      <svg
        role="img"
        aria-label={plot.twoSided
          ? "Above the line, how long each run waited. Below it, how long it worked and was queued."
          : "How long each run worked and was queued."}
        class="absolute inset-x-0 top-5 bottom-0 h-[calc(100%-20px)] w-full overflow-visible"
      >
        {#if band}
          <rect x={band.left} y="-20" width={band.width} height={plot.height + 20} fill="var(--sunk)" />
        {/if}
        <path d={plot.paths.wait} fill="var(--bar-3)" />
        <path d={plot.paths.work} fill="var(--bar)" />
        <path d={plot.paths.queued} fill="var(--bar-2)" />
        <path d={plot.paths.running} fill="var(--run)" />
        <path d={plot.paths.cuts} fill="var(--canvas)" />
        <path d={plot.paths.failed} fill="var(--fail)" />
      </svg>
    </div>

    {#if plot.twoSided}
      <span
        class="border-canvas pointer-events-none absolute inset-x-0 border-t-[1.5px]"
        style:top="{plot.base}px"
      ></span>
      {#if plot.free !== null}
        <span
          class="bg-canvas text-ink-2 pointer-events-none absolute bottom-1.5 py-0.5 pr-2 text-[13px]/4"
          style:left="{plot.free}px"
        >
          {belowTheLine(page.steps)}
        </span>
      {/if}
    {:else}
      <span
        class="border-line-2 pointer-events-none absolute inset-x-0 border-t"
        style:top="{plot.base}px"
      ></span>
    {/if}
    {#if plot.limit}
      <span
        class="border-ink-3 pointer-events-none absolute inset-x-0 border-t-[1.5px] border-dashed"
        style:top="{plot.limit.y}px"
      ></span>
      <span
        class="absolute -left-14 w-12 -translate-y-1/2 text-right text-xs font-semibold tabular-nums"
        style:top="{plot.limit.y}px">{plot.limit.label}</span
      >
    {/if}
    {#each deploys as d (d.at)}
      <span
        class="border-ink-3 pointer-events-none absolute bottom-0 border-l-[1.5px] border-dashed"
        style:left="{d.x}%"
        style:top={d.side === null ? "0" : "-18px"}
      ></span>
      {#if d.side !== null}
        <span
          class="text-ink-2 pointer-events-none absolute -top-6 px-2 text-xs/4 whitespace-nowrap"
          style:left="{d.x}%"
          style:transform={d.side === "left" ? "translateX(-100%)" : undefined}
        >
          <span class="code {d.newest ? 'text-ink font-medium' : ''}">{shortVersion(d.version)}</span>{#if d.newest}
            {" "}deployed {clock(d.at)}{/if}
        </span>
      {/if}
    {/each}

    {#if run && band}
      {@const spent = spentOn(run)}
      <PlotTooltip x={band.left + band.width / 2} y={plot.base} within={across} below={plot.twoSided}>
        <span class="block text-lg/6 font-semibold">
          {duration(run.queued_ms + run.work_ms + run.wait_ms)}
        </span>
        <span class="text-ink-2 block text-xs/[18px]">
          {isRunning(run.status) ? "Still running" : statusWord(run.status)}, created {startedAt(
            run.created_ms,
            page.range,
          )}
        </span>
        {#if spent}<span class="text-ink-2 block text-xs/[18px]">{spent}</span>{/if}
      </PlotTooltip>
    {/if}
  </div>

  <div class="text-ink-3 relative mt-2.5 ml-14 h-5 text-xs tabular-nums">
    {#if times}
      {#each times as time, i (i)}
        <span class="absolute -translate-x-1/2 whitespace-nowrap" style:left="{(100 * (i + 0.5)) / times.length}%">{time}</span>
      {/each}
    {:else}
      {#each ticks as tick (tick.at)}
        <span class="absolute whitespace-nowrap" style:left="{tick.x}%">{tick.label}</span>
      {/each}
      <span class="text-ink absolute right-0 font-medium">Now</span>
    {/if}
  </div>
</section>
