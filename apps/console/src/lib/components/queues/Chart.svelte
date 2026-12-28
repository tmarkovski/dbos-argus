<script lang="ts">
  // Every queue and schedule on one time axis, past the present to what is due.
  import type { Activity } from "$lib/api";
  import { queuesHref } from "$lib/links";
  import { axisTicks, buildAxis, deployMarks, waitHeight } from "$lib/queue-plots";
  import type { QueueLine } from "$lib/queue-story";
  import type { ScheduleLine } from "$lib/schedule-story";
  import PlotTooltip from "../PlotTooltip.svelte";
  import Words from "../Words.svelte";
  import QueueRow, { type Point } from "./QueueRow.svelte";
  import ScheduleRow from "./ScheduleRow.svelte";

  let {
    queues,
    schedules,
    activity,
    now,
    selected,
    related,
    onselect,
  }: {
    queues: QueueLine[];
    schedules: ScheduleLine[];
    activity: Activity;
    now: number;
    /** The links of the row that is picked, and of those that belong to it. */
    selected: string;
    related: string[];
    onselect: () => void;
  } = $props();

  /** Above the rows there is room for the names of deploys, and for times. */
  const HEAD = 44;

  let chartWidth = $state(0);
  let width = $state(0);

  const axis = $derived(buildAxis(activity));
  const longest = $derived(
    Math.max(
      0,
      ...queues.map((q) => Math.max(q.past?.wait_max_ms ?? 0, q.backlog ? now - q.backlog.oldest : 0)),
    ),
  );
  // The oldest run ages every second, the scale only now and then.
  const height = $derived(waitHeight(longest));
  const deploys = $derived(deployMarks(activity.deploys, axis, now, width));
  const ticks = $derived(
    axisTicks(activity.range, axis, now, activity.deploys.map((d) => d.deployed_ms), width),
  );
  const nowAt = $derived(axis.x(now));

  /** What the pointer is on, and the link of the row that is in. */
  let pointed = $state.raw<{ href: string; point: Point } | null>(null);
  const pointIn = (href: string) => (pointed?.href === href ? pointed.point : null);
  const rows = $state<Record<string, HTMLElement>>({});
  const hot = $derived.by(() => {
    const row = pointed && rows[pointed.href];
    if (!pointed || !row) return null;
    const { point } = pointed;
    return {
      ...point,
      x: chartWidth - width + (axis.x(point.ms) / 100) * width,
      y: HEAD + row.offsetTop + row.offsetHeight - 14,
    };
  });

  const banded = $derived(
    schedules.some((s) => [...s.schedule.ran, ...s.schedule.upcoming].some(([, , n]) => n > 1)),
  );
  const cut = $derived(schedules.filter((s) => s.schedule.truncated_ms !== null));

  const ROW =
    "grid rounded-md bg-(--fill) pb-2.5 hover:no-underline md:grid-cols-[var(--labels)_minmax(0,1fr)] md:pb-0";
  /** What a row is filled with, and what is behind its text: in the past, and to come. */
  const look = (href: string) => {
    if (href === selected) {
      return "[--fill:var(--brand-soft)] [--back:var(--brand-soft)] [--ahead:var(--brand-soft)]";
    }
    if (related.includes(href)) return "[--fill:var(--sunk)] [--back:var(--sunk)] [--ahead:var(--sunk)]";
    return (
      "[--fill:transparent] [--back:var(--canvas)] [--ahead:color-mix(in_srgb,var(--sunk)_55%,var(--canvas))] " +
      "hover:[--fill:var(--sunk)] hover:[--back:var(--sunk)] hover:[--ahead:var(--sunk)]"
    );
  };
</script>

{#snippet key(text: string)}
  {text}
{/snippet}

{#snippet heading(title: string, note: string)}
  <div class="border-line mt-5 mb-[3px] flex min-h-8 items-center border-b pl-2 first:mt-0">
    <span class="bg-canvas relative z-1 flex flex-wrap items-baseline gap-x-3 py-0.5 pr-2.5">
      <h2 class="text-[15px] font-semibold">{title}</h2>
      <span class="text-ink-3 text-[13px]">{note}</span>
    </span>
  </div>
{/snippet}

<section aria-label="Every queue and schedule over time" class="min-w-0">
  <div class="text-ink-2 mb-3 flex flex-wrap justify-end gap-x-5 gap-y-1 text-[13px] max-md:justify-start">
    {#if queues.length > 0}
      <span class="flex items-center gap-[7px]">
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
          <path d="M1 14v-4M4 14v-6M7 14v-3" stroke="var(--bar-2)" stroke-width="1.5" />
          <path d="M10.5 14V1" stroke="var(--bar)" stroke-width="2" />
        </svg>
        {@render key("Waited, then started")}
      </span>
      {#each [{ label: "Still waiting", stuck: false }, { label: "Stuck", stuck: true }] as kind (kind.label)}
        {#if queues.some((q) => q.backlog?.stuck === kind.stuck)}
          <span class="flex items-center gap-[7px]">
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
              <path d="M0 14C1 5 6 3 14 1V14z" fill={kind.stuck ? "var(--warn)" : "var(--bar)"} />
            </svg>
            {@render key(kind.label)}
          </span>
        {/if}
      {/each}
    {/if}
    {#if schedules.length > 0}
      {@const mark = "M2 1v12M7 1v12M12 1v12"}
      <span class="flex items-center gap-[7px]">
        <svg width="14" height="14" viewBox="0 0 14 14" stroke-width="2.5" aria-hidden="true">
          <path d={mark} stroke="var(--bar-2)" />
        </svg>
        {@render key("Ran")}
      </span>
      {#if schedules.some((s) => s.schedule.failed.length > 0)}
        <span class="flex items-center gap-[7px]">
          <svg width="4" height="14" viewBox="0 0 4 14" stroke-width="2.5" aria-hidden="true">
            <path d="M2 1v12" stroke="var(--fail)" />
          </svg>
          {@render key("Failed")}
        </span>
      {/if}
      {#if schedules.some((s) => s.schedule.missed.length > 0)}
        <span class="flex items-center gap-[7px]">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <circle cx="7" cy="7" r="5" stroke="var(--warn)" stroke-width="2" />
          </svg>
          {@render key("Nothing ran")}
        </span>
      {/if}
      <span class="flex items-center gap-[7px]">
        <svg width="14" height="14" viewBox="0 0 14 14" stroke-width="2.5" aria-hidden="true">
          <path d={mark} stroke="var(--line-2)" />
        </svg>
        {@render key("Due later")}
      </span>
    {/if}
  </div>

  <div
    bind:clientWidth={chartWidth}
    class="relative -mx-2 [--labels:0px] md:[--labels:244px]"
    style:padding-top="{HEAD}px"
  >
    <!-- Behind the rows: the grid, and the time that is still to come. -->
    <div aria-hidden="true" class="absolute top-0 right-0 bottom-0 left-(--labels)" bind:clientWidth={width}>
      {#each deploys as d (d.version)}
        {#if d.left !== null}
          <span class="text-ink-2 absolute top-0 text-xs whitespace-nowrap" style:left="{d.left}px">
            <span class="code text-ink font-medium">{d.version}</span>{d.note}
          </span>
        {/if}
      {/each}
      {#each ticks as tick (tick.at)}
        <span class="border-line absolute top-11 bottom-0 border-l" style:left="{tick.x}%"></span>
        {#if tick.label !== null}
          <span
            class="text-ink-3 absolute top-5 text-xs/5 whitespace-nowrap tabular-nums"
            style:left="{tick.x}%"
            style:transform={tick.centred ? "translateX(-50%)" : undefined}>{tick.label}</span
          >
        {/if}
      {/each}
      <span class="bg-sunk absolute top-11 right-0 bottom-0 opacity-55" style:left="{nowAt}%"></span>
    </div>

    <div class="relative pb-1.5">
      {#if queues.length > 0}
        {@render heading("Queues", "Height is how long each run waited, on a log scale")}
        {#each queues as line, i (line.name)}
          {@const href = queuesHref({ queue: line.name }, activity.range)}
          <a
            bind:this={rows[href]}
            {href}
            data-sveltekit-noscroll
            data-sveltekit-replacestate
            aria-current={href === selected ? "true" : undefined}
            onclick={onselect}
            class="{ROW} {look(href)}"
          >
            <QueueRow
              {line}
              names={activity.names}
              {axis}
              {height}
              {width}
              {now}
              truncated={activity.truncated_ms}
              scale={i === 0}
              point={pointIn(href)}
              onpoint={(point) => (pointed = point && { href, point })}
            />
          </a>
        {/each}
      {/if}
      {#if schedules.length > 0}
        {@render heading(
          "Schedules",
          banded
            ? "A mark for each time it was due, or a band where they are close together"
            : "One mark for each time it was due",
        )}
        {#each schedules as line (line.name)}
          {@const href = queuesHref({ schedule: line.name }, activity.range)}
          <a
            bind:this={rows[href]}
            {href}
            data-sveltekit-noscroll
            data-sveltekit-replacestate
            aria-current={href === selected ? "true" : undefined}
            onclick={onselect}
            class="{ROW} {look(href)}"
          >
            <ScheduleRow
              {line}
              range={activity.range}
              {axis}
              {width}
              {now}
              point={pointIn(href)}
              onpoint={(point) => (pointed = point && { href, point })}
            />
          </a>
        {/each}
      {/if}
    </div>

    <div aria-hidden="true" class="pointer-events-none absolute top-0 right-0 bottom-0 left-(--labels)">
      {#each deploys as d (d.version)}
        <span
          class="border-ink-3 absolute bottom-0 border-l-[1.5px] border-dashed"
          style:left="{d.x}%"
          style:top={d.left === null ? "44px" : "18px"}
        ></span>
      {/each}
      <span
        class="text-run bg-canvas absolute top-5 -translate-x-1/2 px-0.5 text-xs/5 font-semibold"
        style:left="{nowAt}%">Now</span
      >
      <span class="bg-run absolute top-[42px] bottom-0 w-0.5 -translate-x-px" style:left="{nowAt}%"></span>
    </div>

    {#if hot}
      <PlotTooltip x={hot.x} y={hot.y} within={chartWidth} below>
        <span class="block text-lg/6 font-semibold tabular-nums">{hot.big}</span>
        <span class="block max-w-72 truncate text-[13px]/[18px]"><Words words={[hot.what]} /></span>
        <span class="text-ink-2 block text-xs/[18px]">{hot.note}</span>
      </PlotTooltip>
    {/if}
  </div>

  {#if activity.truncated_ms !== null || cut.length > 0}
    <p class="text-ink-3 mt-3 text-xs">
      There were too many runs to read them all, so what is furthest back is missing.
    </p>
  {/if}
</section>
