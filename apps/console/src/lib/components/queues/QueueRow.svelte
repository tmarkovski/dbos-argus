<script lang="ts" module>
  import type { Words } from "$lib/words";

  /** What is under the pointer: where, what to say about it, and a line to bring it out. */
  export type Point = { ms: number; big: string; what: Words[number]; note: string; mark?: string };
</script>

<script lang="ts">
  import { atWhen, clock, count, duration, plural } from "$lib/format";
  import {
    type Axis,
    barsPath,
    beside,
    FLOOR,
    nearest,
    pile,
    QUEUE_ROW,
    tallest,
  } from "$lib/queue-plots";
  import type { QueueLine } from "$lib/queue-story";
  import Glyph from "../Glyph.svelte";
  import QueueSlots from "../QueueSlots.svelte";

  let {
    line,
    names,
    axis,
    height,
    width,
    now,
    truncated,
    scale,
    point,
    onpoint,
  }: {
    line: QueueLine;
    /** The workflows that its runs point at. */
    names: (string | null)[];
    axis: Axis;
    /** How tall a wait is. */
    height: (ms: number) => number;
    /** Of the plot, in pixels. */
    width: number;
    now: number;
    /** Where its history starts when there were too many runs to read them all. */
    truncated: number | null;
    /** Whether to label the scale. */
    scale: boolean;
    point: Point | null;
    onpoint: (point: Point | null) => void;
  } = $props();

  const SLOW_MS = 10_000;
  const LABELS: [number, string][] = [
    [3_600_000, "1 h"],
    [60_000, "1 min"],
    [1_000, "1 s"],
  ];

  const runs = $derived(line.past?.runs ?? []);
  const quick = $derived(barsPath(runs.filter(([, wait]) => wait < SLOW_MS), axis, height));
  const slow = $derived(barsPath(runs.filter(([, wait]) => wait >= SLOW_MS), axis, height));
  const stuck = $derived(line.backlog?.stuck ?? false);
  const waiting = $derived(line.backlog && pile(line.backlog.oldest, now, axis, height));
  const later = $derived(line.later.filter((ms) => ms > now && ms <= axis.end));

  const remark = $derived.by(() => {
    if (!line.remark) return null;
    const x = axis.x(now);
    const about: [number, number] = waiting
      ? [waiting.left, x]
      : [axis.x(line.past?.slow_first_ms ?? now), axis.x(line.past?.slow_last_ms ?? now)];
    return { ...line.remark, place: beside(line.remark.text, about, width, "before") };
  });

  const limit = $derived(line.slots.total ?? line.slots.perWorker);
  // More run than one worker takes when there are several workers.
  const total = $derived(limit === null ? null : Math.max(limit, line.slots.used));

  function find(ms: number, reach: number): Point | null {
    if (line.backlog && waiting && ms <= now + reach) {
      const { oldest, count: n } = line.backlog;
      if (axis.x(ms + reach) >= waiting.left) {
        return {
          ms: Math.min(now, Math.max(ms, oldest)),
          big: duration(now - oldest),
          what: `${count(n)} waiting`,
          note: `${n === 1 ? "It" : "The first"} was queued ${atWhen(oldest, now)}`,
        };
      }
    }
    const start = nearest(later, (t) => [t, t], ms, reach);
    if (start !== null) {
      const same = later.filter((t) => Math.abs(t - start) < 1000).length;
      return {
        ms: start,
        big: clock(start),
        what: same === 1 ? "One run starts" : `${plural(same, "run")} start`,
        note: `In ${duration(start - now)}`,
      };
    }
    const bar = tallest(runs, ms, reach * 0.6);
    if (bar === null) return null;
    return {
      ms: bar[0],
      big: duration(bar[1]),
      what: { code: names[bar[2]] ?? "Unnamed workflow" },
      note: `Waited, queued ${atWhen(bar[0], now)}`,
      mark: barsPath([bar], axis, height),
    };
  }

  function move(e: PointerEvent & { currentTarget: HTMLElement }) {
    const box = e.currentTarget.getBoundingClientRect();
    const perPixel = (axis.end - axis.since) / box.width;
    onpoint(find(axis.since + (e.clientX - box.left) * perPixel, 7 * perPixel));
  }
</script>

<span
  class="relative z-1 flex min-w-0 gap-2.5 rounded-md bg-(--back) px-2 pt-2 pb-1.5 md:pt-1.5 md:pr-[18px] md:pb-0"
>
  <Glyph kind={line.glyph} class="mt-[3px]" />
  <span class="min-w-0 flex-1">
    <span class="flex justify-between gap-2 text-[13px]/5">
      <span class="code truncate font-medium" title={line.name}>{line.name}</span>
      <span
        class="whitespace-nowrap tabular-nums {stuck
          ? 'text-warn-ink font-semibold'
          : line.backlog
            ? 'text-ink font-semibold'
            : 'text-ink-2'}">{line.state}</span
      >
    </span>
    <span class="text-ink-3 flex h-[18px] items-center justify-between gap-2 text-xs whitespace-nowrap tabular-nums">
      {#if total !== null && total > 10}
        <span>{count(line.slots.used)} of {count(total)} slots</span>
      {:else}
        {@const many = total !== null && total > 7}
        <QueueSlots
          used={total === null ? 0 : line.slots.used}
          {total}
          size={many ? 6.5 : 8.5}
          gap={many ? 2.25 : 3.5}
          outline="var(--ink-3)"
        />
      {/if}
      <span>{line.note}</span>
    </span>
  </span>
</span>

<span
  role="presentation"
  class="relative block"
  style:height="{QUEUE_ROW}px"
  onpointermove={move}
  onpointerdown={move}
  onpointerleave={(e) => e.pointerType === "mouse" && onpoint(null)}
>
  <svg
    role="img"
    aria-label="How long runs on {line.name} waited"
    viewBox="0 0 1000 {QUEUE_ROW}"
    preserveAspectRatio="none"
    fill="none"
    class="absolute inset-0 size-full overflow-visible"
  >
    <path d="M0 {(FLOOR - height(60_000)).toFixed(1)}H1000" stroke="var(--line)" vector-effect="non-scaling-stroke" />
    <path d="M0 {FLOOR}H1000" stroke="var(--line-2)" vector-effect="non-scaling-stroke" />
    <path d={quick} stroke="var(--bar-2)" stroke-width="1.5" vector-effect="non-scaling-stroke" />
    <path d={slow} stroke="var(--bar)" stroke-width="2" vector-effect="non-scaling-stroke" />
    {#if waiting}
      {@const color = stuck ? "var(--warn)" : "var(--bar)"}
      <path
        d={waiting.path}
        fill={color}
        stroke={color}
        stroke-width="1.5"
        stroke-linejoin="round"
        vector-effect="non-scaling-stroke"
      />
    {/if}
    {#each later as ms, i (i)}
      <path
        d="M{(axis.x(ms) * 10).toFixed(1)} {FLOOR - 14}v14"
        stroke="var(--ink)"
        stroke-width="2.5"
        vector-effect="non-scaling-stroke"
      />
    {/each}
    {#if point?.mark}
      <path d={point.mark} stroke="var(--ink)" stroke-width="3" vector-effect="non-scaling-stroke" />
    {/if}
  </svg>
  {#if truncated !== null}
    <span class="hatch absolute left-0 opacity-40" style:width="{axis.x(truncated)}%" style:top="{FLOOR - 14}px" style:height="14px"></span>
  {/if}
  {#if remark}
    <span
      class="absolute top-1 z-1 bg-(--back) px-1 text-xs whitespace-nowrap {remark.strong
        ? 'text-ink font-medium'
        : 'text-ink-2'}"
      style:left={remark.place.left}
      style:right={remark.place.right}>{remark.text}</span
    >
  {/if}
  {#if scale}
    {#each LABELS as [ms, label] (label)}
      <span
        aria-hidden="true"
        class="text-ink-3 absolute right-1.5 bg-(--ahead) pl-1.5 text-xs"
        style:top="{Math.round(FLOOR - height(ms) - 8)}px">{label}</span
      >
    {/each}
  {/if}
</span>
