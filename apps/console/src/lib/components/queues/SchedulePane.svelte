<script lang="ts">
  // Everything about one schedule: whether it ran, when it is due, and how its last
  // runs went.
  import type { Activity, ScheduleActivity } from "$lib/api";
  import type { GlyphKind } from "../Glyph.svelte";
  import { atWhen, count, date, daysAgo, duration, plural, when } from "$lib/format";
  import { queuesHref, runHref, runsHref, workflowHref } from "$lib/links";
  import { recentBars } from "$lib/queue-plots";
  import { INTERNAL_QUEUE } from "$lib/queue-story";
  import { history, scheduleNote, scheduleWord } from "$lib/schedule-story";
  import { nextTimes, zoneInWords } from "$lib/schedules";
  import Glyph from "../Glyph.svelte";
  import NoteBox from "./NoteBox.svelte";

  let {
    schedule,
    glyph,
    activity,
    now,
  }: { schedule: ScheduleActivity; glyph: GlyphKind; activity: Activity; now: number } = $props();

  const BARS = 40;

  const note = $derived(scheduleNote(schedule, activity, now));
  const queue = $derived(schedule.queue_name ?? INTERNAL_QUEUE);
  const queueKnown = $derived(activity.queues.some((q) => q.name === queue));
  const recent = $derived(schedule.recent);
  const bars = $derived(recentBars(recent, BARS));
  // Days are enough for what runs once a day or less.
  const daily = $derived(
    recent.length > 1 && (recent[recent.length - 1].due_ms - recent[0].due_ms) / (recent.length - 1) > 40_000_000,
  );
  const edge = (ms: number) => (!daily ? when(ms, now) : daysAgo(ms, now) === 0 ? "Today" : date(ms));

  const FILLS = { ran: "bg-bar-2", failed: "bg-fail", running: "bg-run" };
  const heading = "mt-[22px] mb-2 text-[13px] font-semibold";
</script>

{#snippet fact(label: string, value: string)}
  <dt class="text-ink-3">{label}</dt>
  <dd class="tabular-nums">{value}</dd>
{/snippet}

<div class="text-ink-2 flex items-center gap-2 text-[13px]">
  <Glyph kind={glyph} />{scheduleWord(schedule, activity, now)}
</div>
<h2 class="code mt-2 text-base/[22px] font-semibold wrap-anywhere">{schedule.name}</h2>
<p class="text-ink-3 mt-0.5 text-xs/[18px]">
  Starts <a href={workflowHref(schedule.workflow_name, activity.range)} class="code quiet-link text-ink-2 wrap-anywhere"
    >{schedule.workflow_name}</a
  >
</p>

{#if note}<NoteBox {note} />{/if}

<dl class="mt-[18px] grid grid-cols-[92px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px]/5">
  <dt class="text-ink-3">When</dt>
  <dd>
    {#if schedule.words}{schedule.words}{/if}
    <span class="code text-ink-3 block text-xs/[18px]">{schedule.cron}</span>
  </dd>
  {@render fact("Time zone", zoneInWords(schedule, now))}
  {@render fact("Next", nextTimes(schedule, now))}
  {#if queueKnown || schedule.queue_name !== null}
    <dt class="text-ink-3">Goes to</dt>
    <dd>
      <a href={queuesHref({ queue }, activity.range)} data-sveltekit-noscroll class="code quiet-link text-[12.5px] wrap-anywhere"
        >{queue}</a
      >
    </dd>
  {/if}
  {@render fact(
    "Catches up",
    schedule.automatic_backfill
      ? "Yes. Times that pass while every worker is down run once one is back."
      : "No. A time that passes while every worker is down is skipped.",
  )}
  {#if schedule.by_hand.length > 0}
    {@render fact(
      "By hand",
      `${plural(schedule.by_hand.length, "run")}, the last ${atWhen(schedule.by_hand[schedule.by_hand.length - 1], now)}`,
    )}
  {/if}
</dl>

{#if recent.length > 0}
  <h3 class={heading}>{recent.length === 1 ? "The last time it was due" : `The last ${count(recent.length)} times it was due`}</h3>
  <div class="border-line-2 relative border-b" style:height="{BARS}px">
    {#each bars as bar, i (recent[i].due_ms)}
      {@const run = recent[i]}
      {@const what =
        bar.kind === "none"
          ? "nothing ran"
          : bar.kind === "running"
            ? "running"
            : `${bar.kind === "failed" ? "failed after" : "took"} ${duration(run.duration_ms)}`}
      <!-- The runs are in the list as well, so these needn't be in the way of the Tab key. -->
      <svelte:element
        this={run.workflow_id ? "a" : "span"}
        href={run.workflow_id ? runHref(run.workflow_id) : undefined}
        tabindex={run.workflow_id ? -1 : undefined}
        title="{when(run.due_ms, now)}, {what}"
        class="group absolute inset-y-0 flex items-end"
        style:left="{(i * 100) / recent.length}%"
        style:width="{100 / recent.length}%"
      >
        <span
          class="mx-auto block {bar.kind === 'none'
            ? `border-[1.5px] border-b-0 border-dashed ${schedule.active ? 'border-warn' : 'border-ink-3'}`
            : `${FILLS[bar.kind]} group-hover:brightness-75`}"
          style:height="{bar.height}px"
          style:width="{(bar.width * recent.length).toFixed(1)}%"
        ></span>
      </svelte:element>
    {/each}
  </div>
  {#if recent.length > 1}
    <div class="text-ink-3 mt-1 flex justify-between text-xs tabular-nums">
      <span>{edge(recent[0].due_ms)}</span>
      <span>{edge(recent[recent.length - 1].due_ms)}</span>
    </div>
  {/if}
  <p class="text-ink-2 mt-2 text-[13px]/[19px]">{history(schedule, now)}</p>
{/if}

{#if schedule.history_runs > 0}
  <p class="mt-5 text-[13px]">
    <a href={runsHref({ name: schedule.workflow_name, range: activity.range })} class="quiet-link">
      Show the runs of <span class="code text-xs">{schedule.workflow_name}</span>
    </a>
  </p>
{/if}
