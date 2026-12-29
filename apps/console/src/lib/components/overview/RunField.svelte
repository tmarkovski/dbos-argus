<script lang="ts">
  import { goto } from "$app/navigation";
  import type { Overview, Range } from "$lib/api";
  import {
    barPath,
    buildField,
    dotPath,
    fitting,
    hit,
    shade,
    SHADES,
    SIZE,
    startedAt,
    timeTicks,
    volume,
    type Dot,
    type Hit,
  } from "$lib/field";
  import { clock, count, day, daysAgo, duration, plural, shortVersion } from "$lib/format";
  import { runHref, workflowHref } from "$lib/links";
  import { statusWord } from "$lib/runs";
  import PlotTooltip from "../PlotTooltip.svelte";

  let {
    overview,
    focus,
    clear,
  }: {
    overview: Overview;
    /** The workflow to bring out, if any. */
    focus: string | null;
    clear: () => void;
  } = $props();

  const IN_WORDS: Record<Range, { span: string; bucket: string }> = {
    "1h": { span: "the last hour", bucket: "minute" },
    "24h": { span: "the last 24 hours", bucket: "half hour" },
    "7d": { span: "the last 7 days", bucket: "three hours" },
    "30d": { span: "the last 30 days", bucket: "twelve hours" },
  };

  let width = $state(0);
  let height = $state(0);

  const field = $derived(buildField(overview));
  const dense = $derived(field.cells.length > 0);
  const mine = $derived((name: string | null) => focus === null || name === focus);

  const paths = $derived.by(() => {
    const quiet = (d: Dot) => d.kind === "done" || d.kind === "queued";
    const pick = (test: (d: Dot) => boolean) => dotPath(field.dots.filter(test));
    return {
      rest: pick((d) => quiet(d) && !(focus !== null && mine(d.name))),
      lit: focus === null ? "" : pick((d) => quiet(d) && mine(d.name)),
      failed: pick((d) => d.kind === "failed" && mine(d.name)),
      failedElsewhere: focus === null ? "" : pick((d) => d.kind === "failed" && !mine(d.name)),
      running: pick((d) => d.kind === "running" && mine(d.name)),
    };
  });
  const everyCell = $derived(shade(field, () => true));
  const litCells = $derived(focus === null ? null : shade(field, mine));

  const bars = $derived.by(() => {
    const { others, failed } = volume(overview, field, focus);
    const most = Math.max(1, ...others.map((n, i) => n + failed[i]));
    const step = field.columnWidth;
    const width = Math.max(step - 1.8, step * 0.6);
    return {
      others: barPath(others, failed, most, step, width, 100),
      failed: barPath(failed, null, most, step, width, 100),
    };
  });

  const across = (ms: number) => (100 * (ms - field.since)) / field.span;
  const ticks = $derived(
    fitting(
      timeTicks(overview.range, overview.since_ms, overview.until_ms).map((t) => ({
        ...t,
        x: across(t.at),
      })),
      width,
    ),
  );

  /** Newest first, and only as many labels as fit. */
  const deploys = $derived.by(() => {
    const found = overview.versions
      .filter((v) => v.deployed_ms !== null && v.deployed_ms > field.since)
      .map((v) => ({ version: v.version, at: v.deployed_ms ?? 0, x: across(v.deployed_ms ?? 0) }))
      .sort((a, b) => b.at - a.at);
    let line = Infinity;
    let label = Infinity;
    return found.flatMap((d, i) => {
      if (line - d.x < 0.8) return [];
      line = d.x;
      // The newest one's label is longer: it says when.
      const room = i === 0 || label - d.x > (label === found[0].x && !dense ? 13 : 7);
      if (room) label = d.x;
      return [{ ...d, labelled: room, newest: i === 0 }];
    });
  });

  let hot = $state.raw<Hit | null>(null);
  $effect(() => {
    void [overview, focus];
    hot = null;
  });

  // A finger has no hover: the first tap shows a run, the second opens it.
  let justShown = false;
  function point(e: PointerEvent & { currentTarget: HTMLElement }) {
    const box = e.currentTarget.getBoundingClientRect();
    const at = { x: e.clientX - box.left, y: e.clientY - box.top, width: box.width, height: box.height };
    const found = hit(field, at, mine);
    const same =
      found?.kind === "dot"
        ? hot?.kind === "dot" && hot.dot.id === found.dot.id
        : found?.kind === "cell" && hot?.kind === "cell" && hot.path === found.path;
    if (e.type === "pointerdown") justShown = e.pointerType === "touch" && !same;
    if (!same) hot = found;
  }
  function open() {
    if (justShown || hot?.kind !== "dot") return;
    void goto(runHref(hot.dot.id));
  }

  const HOT_COLOR = {
    done: "var(--dot)",
    queued: "var(--dot)",
    failed: "var(--fail)",
    running: "var(--run)",
  };
</script>

{#snippet dots(d: string, color: string, size: number, opacity?: number)}
  <path
    {d}
    fill="none"
    stroke={color}
    stroke-width={size}
    stroke-linecap="round"
    vector-effect="non-scaling-stroke"
    {opacity}
  />
{/snippet}

<section aria-labelledby="field">
  <div class="flex min-h-11 flex-wrap items-center justify-between gap-x-6 gap-y-2">
    <h2 id="field" class="text-[15px] font-semibold">
      Every {#if focus !== null}<span class="code">{focus}</span>{" "}{/if}run in {IN_WORDS[overview.range].span}
    </h2>
    <div class="text-ink-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-[13px]">
      {#if focus !== null}
        <a href={workflowHref(focus, overview.range)} class="quiet-link text-ink leading-8 font-medium">
          Open the workflow page
        </a>
        <button
          type="button"
          onclick={clear}
          class="text-ink hover:bg-sunk h-8 rounded-lg px-3 font-medium shadow-[inset_0_0_0_1px_var(--line-2)]"
        >
          Show all runs
        </button>
      {/if}
      {#if dense}
        <span class="flex items-center gap-[7px]">
          <svg
            width="58"
            height="10"
            viewBox="0 0 58 10"
            fill={focus === null ? "var(--dot)" : "var(--ink)"}
            aria-hidden="true"
          >
            {#each SHADES as opacity, i (i)}
              <rect x={i * 12} width="10" height="10" {opacity} />
            {/each}
          </svg>
          1 to {count((litCells ?? everyCell).most)} succeeded
        </span>
      {:else}
        <span class="flex items-center gap-[7px]">
          <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true">
            <circle cx="4" cy="4" r="3" fill="var(--dot)" />
          </svg>
          Succeeded
        </span>
      {/if}
      <span class="flex items-center gap-[7px]">
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <circle cx="5" cy="5" r="4.5" fill="var(--fail)" />
        </svg>
        Failed
      </span>
      <span class="flex items-center gap-[7px]">
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <circle cx="6" cy="6" r="4.6" fill="none" stroke="var(--run)" stroke-width="2" />
        </svg>
        Running
      </span>
    </div>
  </div>

  <div
    bind:clientWidth={width}
    bind:clientHeight={height}
    class="relative mt-[30px] ml-14 h-[340px]"
  >
    {#each field.grid as line (line.label)}
      <span class="border-line absolute inset-x-0 border-t" style:top="{line.y / 10}%"></span>
      <span
        class="text-ink-3 absolute -left-14 w-12 -translate-y-1/2 text-right text-xs tabular-nums"
        style:top="{line.y / 10}%"
      >
        {line.label}
      </span>
    {/each}
    {#each deploys as d (d.at)}
      <span
        class="border-ink-3 absolute -bottom-[66px] border-l-[1.5px] border-dashed"
        style:left="{d.x}%"
        style:top={d.labelled ? "-8px" : "0"}
      ></span>
      {#if d.labelled}
        <span
          class="text-ink-2 absolute -top-7 text-xs whitespace-nowrap {d.newest ? '' : 'max-md:hidden'}"
          style:left="{d.x}%"
          style:transform="translateX({d.x > 92 ? '-100%' : d.x < 6 ? '0' : '-50%'})"
        >
          <span class="code {d.newest ? 'text-ink font-medium' : ''}">{shortVersion(d.version)}</span>{#if d.newest && !dense}
            {" "}deployed {clock(d.at)}{/if}
        </span>
      {/if}
    {/each}

    <!-- The list of runs has everything that is in here, for whoever can't point. -->
    <div
      role="presentation"
      class="absolute inset-0 {hot?.kind === 'dot' ? 'cursor-pointer' : 'cursor-crosshair'}"
      onpointermove={point}
      onpointerdown={point}
      onpointerleave={(e) => e.pointerType === "mouse" && (hot = null)}
      onclick={open}
    >
      <svg
        role="img"
        aria-label="Each dot is one run, placed by when it started and how long it took."
        viewBox="0 0 {SIZE} {SIZE}"
        preserveAspectRatio="none"
        class="absolute inset-0 size-full overflow-visible"
      >
        {#if dense}
          <g fill="var(--dot)" opacity={focus === null ? 1 : 0.35}>
            {#each everyCell.paths as d, i (i)}<path {d} opacity={SHADES[i]} />{/each}
          </g>
          {#if litCells}
            <g fill="var(--ink)">
              {#each litCells.paths as d, i (i)}<path {d} opacity={SHADES[i]} />{/each}
            </g>
          {/if}
        {/if}
        {@render dots(paths.rest, "var(--dot)", 5, focus === null ? 0.8 : 0.28)}
        {@render dots(paths.lit, "var(--canvas)", 10)}
        {@render dots(paths.lit, "var(--ink)", 7)}
        {@render dots(paths.failedElsewhere, "var(--fail)", 6, 0.22)}
        {@render dots(paths.failed, "var(--canvas)", dense ? 8 : 13)}
        {@render dots(paths.failed, "var(--fail)", dense ? 6 : 9)}
        {@render dots(paths.running, "var(--run)", 12)}
        {@render dots(paths.running, "var(--canvas)", 7)}
        {#if hot?.kind === "cell"}
          <path
            d={hot.path}
            fill="none"
            stroke="var(--ink)"
            stroke-width="2"
            vector-effect="non-scaling-stroke"
          />
        {:else if hot?.kind === "dot"}
          {@render dots(dotPath([hot.dot]), "var(--ink)", 15)}
          {@render dots(dotPath([hot.dot]), HOT_COLOR[hot.dot.kind], 10)}
        {/if}
      </svg>
    </div>

    {#if hot?.kind === "dot"}
      {@const run = hot.dot}
      <PlotTooltip x={(run.x / SIZE) * width} y={(run.y / SIZE) * height} within={width}>
        <span class="block text-lg/6 font-semibold">{duration(run.duration)}</span>
        <span class="code block truncate text-[13px]">{run.name ?? run.id}</span>
        <span class="text-ink-2 block text-xs">
          {run.kind === "running" ? "Still running" : statusWord(run.status)}, started {startedAt(
            run.created,
            overview.range,
          )}
        </span>
      </PlotTooltip>
    {:else if hot?.kind === "cell"}
      {@const from = field.since + hot.column * overview.bucket_ms}
      {@const to = Math.min(from + overview.bucket_ms, overview.until_ms)}
      {@const [shortest, longest] = field.rowRange(hot.row)}
      <PlotTooltip
        x={((hot.column + 0.5) * field.columnWidth * width) / SIZE}
        y={height - ((hot.row + 0.5) * field.rowHeight * height) / SIZE}
        within={width}
      >
        <span class="block text-lg/6 font-semibold">{plural(hot.count, "run")}</span>
        <span class="block text-[13px]">{duration(shortest)} to {duration(longest)}</span>
        <span class="text-ink-2 block text-xs">
          {day(from)}, {clock(from)} to {daysAgo(from, to) === 0 ? "" : `${day(to)}, `}{clock(to)}
        </span>
      </PlotTooltip>
    {/if}
  </div>

  <div class="mt-3.5 ml-14">
    <svg
      role="img"
      aria-label="How many runs started over time, with failures in red."
      viewBox="0 0 {SIZE} 100"
      preserveAspectRatio="none"
      class="block h-11 w-full"
    >
      <path d={bars.others} fill="var(--bar-2)" />
      <path d={bars.failed} fill="var(--fail)" />
    </svg>
    <div class="text-ink-3 relative mt-2 h-5 text-xs tabular-nums">
      {#each ticks as tick (tick.at)}
        <span
          class="absolute whitespace-nowrap"
          style:left="{tick.x}%"
          style:transform={tick.x < 2 ? undefined : "translateX(-50%)"}
        >
          {tick.label}
        </span>
      {/each}
      <span class="text-ink absolute right-0 font-medium">Now</span>
    </div>
  </div>
  <p class="text-ink-3 mt-3.5 ml-14 text-xs/[18px]">
    Height is how long the run took.
    {#if dense}
      A stronger shade means more runs.
      {overview.runs.failure_sample > 1
        ? `One in ${overview.runs.failure_sample} failed runs has a dot, and every unfinished one.`
        : "Each failed or unfinished run has its own dot."}
    {/if}
    Bars count runs started per {IN_WORDS[overview.range].bucket}.
  </p>
</section>
