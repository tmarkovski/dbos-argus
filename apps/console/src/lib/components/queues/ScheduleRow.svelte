<script lang="ts">
  import type { Range, Stretch } from "$lib/api";
  import { startedAt } from "$lib/field";
  import { count, duration, plural, when } from "$lib/format";
  import { type Axis, beside, duePaths, nearest, SCHEDULE_ROW } from "$lib/queue-plots";
  import type { ScheduleLine } from "$lib/schedule-story";
  import Glyph from "../Glyph.svelte";
  import type { Point } from "./QueueRow.svelte";

  let {
    line,
    range,
    axis,
    width,
    now,
    point,
    onpoint,
  }: {
    line: ScheduleLine;
    range: Range;
    axis: Axis;
    /** Of the plot, in pixels. */
    width: number;
    now: number;
    point: Point | null;
    onpoint: (point: Point | null) => void;
  } = $props();

  const schedule = $derived(line.schedule);
  const single = (times: number[]): Stretch[] => times.map((t) => [t, t, 1]);

  const ran = $derived(duePaths([...schedule.ran, ...single(schedule.by_hand)], axis));
  const failed = $derived(duePaths(single(schedule.failed), axis).marks);
  const upcoming = $derived(duePaths(schedule.upcoming, axis));

  const remark = $derived.by(() => {
    const last = schedule.missed.at(-1);
    if (!last) return null;
    return beside(line.remark, [axis.x(last[0]), axis.x(last[1])], width - 14, "after");
  });

  type Kind = "ran" | "failed" | "by hand" | "missed" | "due";
  const of = (kind: Kind) => (times: Stretch) => ({ kind, times });
  // Of two that are just as close, the later one in here wins.
  const all = $derived([
    ...schedule.upcoming.map(of("due")),
    ...schedule.ran.map(of("ran")),
    ...single(schedule.by_hand).map(of("by hand")),
    ...single(schedule.failed).map(of("failed")),
    ...schedule.missed.map(of("missed")),
  ]);

  function describe({ kind, times }: { kind: Kind; times: Stretch }, ms: number): Point {
    const [first, last, n] = times;
    const base = { what: { code: line.name } };
    if (n === 1) {
      const note = {
        ran: "Ran",
        failed: "Ran, and failed",
        "by hand": "Started by hand",
        missed: "Nothing ran",
        due: `Due in ${duration(first - now)}`,
      }[kind];
      const big = startedAt(first, range === "1h" ? "24h" : range);
      const mark = kind === "missed" ? undefined : duePaths([times], axis).marks;
      return { ...base, ms: first, big, note, mark };
    }
    const at = Math.max(first, Math.min(ms, last));
    const span = `${when(first, now)} to ${when(last, now)}`;
    if (kind === "due") return { ...base, ms: at, big: "Due later", note: line.when };
    return kind === "missed"
      ? { ...base, ms: at, big: `${count(n)} times`, note: `Nothing ran, ${span}` }
      : { ...base, ms: at, big: plural(n, "run"), note: span };
  }

  function move(e: PointerEvent & { currentTarget: HTMLElement }) {
    const box = e.currentTarget.getBoundingClientRect();
    const perPixel = (axis.end - axis.since) / box.width;
    const ms = axis.since + (e.clientX - box.left) * perPixel;
    const found = nearest(all, ({ times: [first, last] }) => [first, last], ms, 8 * perPixel);
    onpoint(found && describe(found, ms));
  }
</script>

<span
  class="relative z-1 flex min-w-0 gap-2.5 rounded-md bg-(--back) px-2 pt-2 pb-1.5 md:pt-1.5 md:pb-0"
>
  <Glyph kind={line.glyph} class="mt-[3px]" />
  <span class="min-w-0 flex-1">
    <span class="code block truncate text-[13px]/5 font-medium" title={line.name}>{line.name}</span>
    <span class="text-ink-3 block truncate text-xs tabular-nums" title={line.when}>{line.when}</span>
  </span>
</span>

{#snippet marks(d: { marks: string; bands: string }, color: string)}
  <path d={d.bands} fill={color} />
  <path d={d.marks} stroke={color} vector-effect="non-scaling-stroke" class="stroke-1 md:stroke-[2.5px]" />
{/snippet}

<span
  role="presentation"
  class="relative block"
  style:height="{SCHEDULE_ROW}px"
  onpointermove={move}
  onpointerdown={move}
  onpointerleave={(e) => e.pointerType === "mouse" && onpoint(null)}
>
  <svg
    role="img"
    aria-label="When {line.name} ran and when it is due next"
    viewBox="0 0 1000 {SCHEDULE_ROW}"
    preserveAspectRatio="none"
    fill="none"
    class="absolute inset-0 size-full overflow-visible"
  >
    <path d="M0 {SCHEDULE_ROW / 2}H1000" stroke="var(--line)" vector-effect="non-scaling-stroke" />
    {@render marks(ran, "var(--bar-2)")}
    {@render marks(upcoming, "var(--line-2)")}
    <path d={failed} stroke="var(--fail)" stroke-width="2.5" vector-effect="non-scaling-stroke" />
    {#if point?.mark}
      <path d={point.mark} stroke="var(--ink)" stroke-width="3.5" vector-effect="non-scaling-stroke" />
    {/if}
  </svg>
  {#each schedule.missed as [first, last] (first)}
    <span
      class="bg-canvas absolute top-4 h-3 rounded-full border-2 {schedule.active
        ? 'border-warn'
        : 'border-ink-3 border-dashed'}"
      style:left="calc({axis.x(first)}% - 6px)"
      style:width="calc({axis.x(last) - axis.x(first)}% + 12px)"
    ></span>
  {/each}
  {#if remark}
    <span
      class="absolute top-3.5 z-1 bg-(--back) px-1 text-xs whitespace-nowrap {schedule.active
        ? 'text-ink font-medium'
        : 'text-ink-2'}"
      style:left={remark.left}
      style:right={remark.right}
      style:margin-inline="3px">{line.remark}</span
    >
  {/if}
</span>
