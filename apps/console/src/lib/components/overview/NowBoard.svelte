<script lang="ts">
  import { onMount, type Snippet } from "svelte";
  import type { Activity, Live, LiveRun, Stretch } from "$lib/api";
  import { clock } from "$lib/clock.svelte";
  import { atWhen, clockSeconds, count, elapsed, shortId, when } from "$lib/format";
  import { queuesHref, runHref, runsHref } from "$lib/links";
  import { AHEAD_MS, apart, nowScale, onTheBar, thinned } from "$lib/now";
  import { lanes, waitInBrief, whyWaiting, type Lane } from "$lib/queues";
  import { isOverdue, known, waitEnds } from "$lib/runs";
  import { cadence, missedInWords } from "$lib/schedules";
  import Glyph from "../Glyph.svelte";
  import QueueSlots from "../QueueSlots.svelte";

  let { live, activity }: { live: Live; activity: Activity | null } = $props();

  const RUNS_AT_MOST = 30;
  const RINGS_AT_MOST = 24;
  const RING_GAP = 12;
  /** Roughly, for 12 px text. */
  const PER_CHARACTER = 6.1;

  const now = $derived(clock.now);
  const waiting = $derived(lanes(live, now));
  const delayed = $derived(live.waiting.filter((g) => g.delayed));
  const schedules = $derived(
    [...(activity?.schedules ?? [])].sort(
      (a, b) =>
        Number(b.active) - Number(a.active) || (a.next_ms ?? Infinity) - (b.next_ms ?? Infinity),
    ),
  );
  const runs = $derived(live.runs.slice(0, RUNS_AT_MOST));
  const running = $derived(live.running + live.suspended);

  const scale = $derived(
    nowScale(now, Math.min(now, ...runs.map((r) => r.started_ms), ...waiting.map((l) => l.oldest))),
  );
  const x = $derived(scale.x);
  let plotWidth = $state(0);
  let scroller = $state<HTMLElement>();
  let nowLine = $state<HTMLElement>();

  // Where the board is wider than the screen, start at the present, not a day ago.
  onMount(() => {
    if (scroller && nowLine) scroller.scrollLeft = nowLine.offsetLeft - scroller.clientWidth + 90;
  });

  const px = (percent: number) => (percent / 100) * plotWidth;

  function describe(run: LiveRun) {
    const usual = live.usual[run.name ?? ""];
    const overdue = isOverdue(run.started_ms, usual, now);
    const from = x(run.started_ms);
    // Where it became longer than 95% of past runs.
    const turn = overdue ? Math.max(from, x(run.started_ms + (known(usual)?.p95_ms ?? 0))) : scale.now;
    const text = overdue ? onTheBar(run) : "";
    const unread =
      run.unread === 0 ? "" : run.unread === 1 ? "One message, not read" : `${run.unread} messages, not read`;
    return {
      run,
      overdue,
      from,
      turn,
      ends: waitEnds(run),
      far: run.attempts > 2 || (overdue && now - run.started_ms > 3 * (known(usual)?.p95_ms ?? 0)),
      text: px(scale.now - turn) > text.length * PER_CHARACTER + 20 ? text : "",
      unread: px(scale.now - from) > unread.length * PER_CHARACTER + 40 ? unread : "",
    };
  }

  function rings(times: number[]) {
    const shown = times.slice(0, RINGS_AT_MOST);
    return apart(shown.map((t) => px(x(t))), RING_GAP);
  }

  /** Beside the rings, on whichever side has room before the present. */
  function reason(lane: Lane, i: number, at: number[]) {
    const before = waiting[i - 1];
    const repeated = before?.queue === lane.queue && before.reason.kind === lane.reason.kind;
    const [first, last] = [at[0] ?? 0, at.at(-1) ?? 0];
    for (const text of repeated ? [] : [whyWaiting(lane, now), waitInBrief(lane, now)]) {
      const needed = text.length * PER_CHARACTER + 24;
      if (px(scale.now) - last > needed) return { text, left: `${last + 16}px`, right: undefined };
      if (first > needed) return { text, left: undefined, right: `${plotWidth - first + 14}px` };
    }
    return { text: "", left: undefined, right: undefined };
  }

  /** Due times one by one, and those so close together that they are one band. */
  function marks(stretches: Stretch[]) {
    return {
      single: thinned(stretches.filter(([, , n]) => n === 1).map(([at]) => at), scale, now),
      bands: stretches.filter(([, , n]) => n > 1).map(([from, to]) => ({ from: x(from), to: x(to) })),
    };
  }

  const LEGEND_BOX = "h-3 w-[18px] rounded-[2.5px]";
</script>

{#snippet heading(title: string, note: string)}
  <div
    class="border-line mt-4 mb-1.5 flex h-[34px] items-center gap-2.5 border-b pl-2 first:mt-0"
  >
    <h2 class="sticky left-2 text-[15px] font-semibold">{title}</h2>
    <span class="text-ink-3 text-[13px] max-md:hidden">{note}</span>
  </div>
{/snippet}

{#snippet row(href: string, label: Snippet, value: Snippet, plot: Snippet)}
  <a
    {href}
    class="hover:bg-sunk/70 grid h-[34px] grid-cols-[var(--labels)_minmax(0,1fr)] rounded-md hover:no-underline"
  >
    <span
      class="bg-canvas sticky left-0 z-10 flex min-w-0 items-center gap-2 pr-5 pl-2 whitespace-nowrap max-md:flex-col max-md:items-start max-md:justify-center max-md:gap-0 max-md:pr-2 max-md:text-xs/4 md:static md:bg-transparent"
    >
      {@render label()}
      <span class="font-medium tabular-nums md:ml-auto">{@render value()}</span>
    </span>
    <span class="relative">{@render plot()}</span>
  </a>
{/snippet}

{#snippet ring(left: string, look: string, title?: string, width?: string)}
  <span
    {title}
    class="bg-canvas absolute top-[11.5px] size-[11px] rounded-full border-2 {look}"
    style:left
    style:width
  ></span>
{/snippet}

{#snippet aside(text: string, left?: string, right?: string, look = "text-ink-2")}
  <span class="absolute top-[7px] text-xs/5 whitespace-nowrap {look}" style:left style:right>
    {text}
  </span>
{/snippet}

<section aria-label="Everything running, queued or due">
  <div class="text-ink-2 mb-3.5 flex flex-wrap gap-x-5 gap-y-1 text-[13px] sm:justify-end">
    <span class="flex items-center gap-[7px]"><span class="bg-run {LEGEND_BOX}"></span>Running</span>
    <span class="flex items-center gap-[7px]">
      <span class="bg-warn-soft border-warn border-[1.5px] {LEGEND_BOX}"></span>
      Longer than 95% of past runs
    </span>
    <span class="flex items-center gap-[7px]"><span class="hatch {LEGEND_BOX}"></span>Can still wait</span>
    <span class="flex items-center gap-[7px]">
      <span class="border-ink-2 size-[11px] rounded-full border-2"></span>One queued run
    </span>
  </div>

  <div class="-mx-2 overflow-x-auto" bind:this={scroller}>
    <div class="relative min-w-[820px] [--labels:150px] md:min-w-[1080px] md:[--labels:320px]">
      <!-- Scale and grid, behind everything. -->
      <div class="absolute inset-y-0 right-0 left-[var(--labels)]" bind:clientWidth={plotWidth}>
        {#each scale.marks as mark (mark.label + (mark.x > scale.now))}
          <span
            class="text-ink-3 absolute top-0 -translate-x-1/2 text-xs/5 whitespace-nowrap tabular-nums"
            style:left="{Math.min(mark.x, 98.6)}%">{mark.label}</span
          >
          <span class="border-line absolute top-[30px] bottom-0 border-l" style:left="{mark.x}%"></span>
        {/each}
        <span
          class="text-run absolute top-0 -translate-x-1/2 text-xs/5 font-semibold tabular-nums"
          style:left="{scale.now}%">{clockSeconds(now)}</span
        >
        <span
          class="bg-sunk absolute top-[30px] right-0 bottom-0 opacity-55"
          style:left="{scale.now}%"
        ></span>
      </div>

      <div class="relative pt-[30px] pb-2">
        {@render heading("Running", count(running))}
        {#each runs as r (r.workflow_id)}
          {@const d = describe(r)}
          {#snippet label()}
            <span class="code max-w-full flex-none truncate text-[12.5px] font-medium max-md:text-xs md:max-w-[75%]">{r.name ?? "unnamed"}</span>
            <span class="code text-ink-3 min-w-0 truncate text-xs max-md:hidden">{shortId(r.workflow_id)}</span>
          {/snippet}
          {#snippet value()}
            <span class={d.far ? "text-warn-ink font-semibold" : ""}>{elapsed(now - r.started_ms)}</span>
          {/snippet}
          {#snippet plot()}
            <span
              class="bg-run absolute top-[9px] h-4 min-w-0.5 rounded-l-[3px]"
              style:left="{d.from}%"
              style:width="{d.turn - d.from}%"
            ></span>
            {#if d.overdue}
              <span
                class="bg-warn-soft border-warn absolute top-[9px] h-4 border-[1.5px] border-r-0"
                style:left="{d.turn}%"
                style:width="{scale.now - d.turn}%"
              ></span>
            {/if}
            {#if d.ends !== null && d.ends > now}
              <span
                class="hatch absolute top-[9px] h-4 rounded-r-[3px]"
                style:left="{scale.now}%"
                style:width="{x(d.ends) - scale.now}%"
              ></span>
            {/if}
            {#if d.text}
              <span
                class="absolute top-[9px] text-xs/4 whitespace-nowrap"
                style:left="calc({d.turn}% + 10px)">{d.text}</span
              >
            {:else if d.unread}
              <span
                class="absolute top-[9px] flex h-4 items-center gap-1.5 text-[11.5px]/4 whitespace-nowrap {d.overdue
                  ? 'text-ink'
                  : 'text-on-state'}"
                style:left="calc({d.from}% + 12px)"
              >
                <Glyph kind="mail" size={13} />{d.unread}
              </span>
            {/if}
            {#if r.deadline_ms !== null}
              {@const near = r.deadline_ms - now < 15 * 60_000 && d.far}
              {@const at = x(r.deadline_ms)}
              <span
                class="absolute top-[7px] h-5 border-l-2 {near ? 'border-warn' : 'border-ink-3'}"
                style:left="{at}%"
              ></span>
              {@render aside(
                `Times out ${when(r.deadline_ms, now)}`,
                at > 88 ? undefined : `calc(${at}% + 9px)`,
                at > 88 ? `calc(${100 - at}% + 9px)` : undefined,
                near ? "text-ink font-semibold" : "text-ink-2",
              )}
            {:else if d.far}
              {@const at = Math.max(scale.now, d.ends === null ? 0 : x(d.ends))}
              {#if at < 88}
                {@render aside("No timeout set", `calc(${at}% + 12px)`)}
              {/if}
            {/if}
          {/snippet}
          {@render row(runHref(r.workflow_id), label, value, plot)}
        {:else}
          <p class="text-ink-2 h-[34px] pl-2 leading-[34px]">Nothing is running.</p>
        {/each}
        {#if running > runs.length}
          <a
            href={runsHref({ show: "unfinished" })}
            class="quiet-link text-ink-2 ml-2 inline-block text-[13px]/[34px]"
          >
            {count(running - runs.length)} more, all started later
          </a>
        {/if}

        {@render heading("Queued", count(live.enqueued))}
        {#each waiting as lane, i (`${lane.queue} ${lane.partition} ${lane.version}`)}
          {@const at = rings(lane.runs.map((r) => r.created_ms).sort((a, b) => a - b))}
          {@const why = reason(lane, i, at)}
          {#snippet label()}
            <span class="code max-w-full flex-none truncate text-[12.5px] font-medium max-md:text-xs md:max-w-[75%]">{lane.queue ?? "no queue"}</span>
            {#if lane.partition !== null}
              <span class="code text-ink-3 min-w-0 truncate text-xs max-md:hidden">{lane.partition}</span>
            {/if}
            {#if lane.slots}
              <span class="flex max-md:hidden">
                <QueueSlots
                  used={lane.slots.used}
                  total={lane.slots.total ?? lane.slots.perWorker}
                  size={8.5}
                  max={6}
                  outline="var(--ink-3)"
                />
              </span>
            {/if}
          {/snippet}
          {#snippet value()}
            {count(lane.count)}<span class="text-ink-3 font-normal"
              >, oldest {elapsed(now - lane.oldest)}</span
            >
          {/snippet}
          {#snippet plot()}
            {#each at as left, k (k)}
              {@render ring(`${left - 5.5}px`, lane.stuck ? "border-warn" : "border-ink-2")}
            {/each}
            {#if lane.count > at.length}
              {@render aside(`and ${count(lane.count - at.length)} more`, `${(at.at(-1) ?? 0) + 14}px`)}
            {:else if why.text}
              {@render aside(
                why.text,
                why.left,
                why.right,
                lane.stuck ? "text-ink font-medium" : "text-ink-2",
              )}
            {/if}
          {/snippet}
          {@render row(queuesHref({ queue: lane.queue }), label, value, plot)}
        {:else}
          <p class="text-ink-2 h-[34px] pl-2 leading-[34px]">Nothing is waiting for a worker.</p>
        {/each}

        {#if delayed.length > 0 || schedules.length > 0}
          {@render heading("Starting later", "from delays and schedules")}
        {/if}
        {#each delayed as group (`${group.name} ${group.queue_name} ${group.partition} ${group.version}`)}
          {@const times = group.runs.flatMap((r) => r.delay_until_ms ?? []).sort((a, b) => a - b)}
          {@const at = rings(times)}
          {#snippet label()}
            <span class="code max-w-full flex-none truncate text-[12.5px] font-medium max-md:text-xs md:max-w-[75%]">{group.name ?? "unnamed"}</span>
            <span class="text-ink-3 text-xs max-md:hidden">delayed</span>
          {/snippet}
          {#snippet value()}{count(group.count)}{/snippet}
          {#snippet plot()}
            {#each at as left, k (k)}
              {@const time = when(times[k], now)}
              {@const needed = time.length * PER_CHARACTER + 16}
              {@render ring(`${Math.min(left, plotWidth) - 5.5}px`, "border-ink", time)}
              {#if (at[k + 1] ?? plotWidth) - left > needed}
                {@render aside(time, `${left + 11}px`, undefined, "text-ink")}
              {:else if at[k + 1] === undefined && left - (at[k - 1] ?? 0) > 2 * needed}
                {@render aside(time, undefined, `${plotWidth - left + 11}px`, "text-ink")}
              {/if}
            {/each}
          {/snippet}
          {@render row(
            group.count === 1
              ? runHref(group.runs[0].workflow_id)
              : runsHref({ name: group.name, show: "unfinished" }),
            label,
            value,
            plot,
          )}
        {/each}
        {#each schedules as s (s.name)}
          {@const past = marks(s.ran)}
          {@const next = marks(s.upcoming.filter(([first, last]) => last > now && first < now + AHEAD_MS))}
          {@const words = cadence(s, now)}
          {@const lastMissed = s.missed.at(-1)}
          {#snippet label()}
            <span class="code max-w-full flex-none truncate text-[12.5px] font-medium max-md:text-xs md:max-w-[75%]" title={s.name}>{s.name}</span>
          {/snippet}
          {#snippet value()}
            <span class="text-ink-2 font-normal">
              {!s.active ? "paused" : s.words ? words.charAt(0).toLowerCase() + words.slice(1) : words}
            </span>
          {/snippet}
          {#snippet plot()}
            {#each past.bands as band (band.from)}
              <span class="bg-line absolute top-3 h-2.5" style:left="{band.from}%" style:width="{band.to - band.from}%"></span>
            {/each}
            {#each next.bands as band (band.from)}
              <span class="bg-bar-3 absolute top-3 h-2.5" style:left="{band.from}%" style:width="{band.to - band.from}%"></span>
            {/each}
            {#each past.single as t (t)}
              <span class="border-line-2 absolute top-3 h-2.5 border-l-[1.5px]" style:left="{x(t)}%"></span>
            {/each}
            {#each next.single as t (t)}
              <span class="border-ink absolute top-[9px] h-4 border-l-2" style:left="{x(t)}%"></span>
            {/each}
            {#each s.missed as [first, last, n] (first)}
              {@render ring(
                `calc(${x(first)}% - 5.5px)`,
                s.active ? "border-warn" : "border-ink-3 border-dashed !border-[1.5px]",
                n === 1
                  ? `Nothing ran ${atWhen(first, now)}`
                  : `Nothing ran ${n} times from ${when(first, now)} to ${when(last, now)}`,
                n === 1 ? undefined : `calc(${x(last) - x(first)}% + 11px)`,
              )}
            {/each}
            {#if lastMissed}
              {@render aside(
                missedInWords(s, schedules, now),
                `calc(${x(lastMissed[1])}% + 13px)`,
                undefined,
                s.active ? "text-ink font-medium" : "text-ink-2",
              )}
            {/if}
          {/snippet}
          {@render row(queuesHref({ schedule: s.name }), label, value, plot)}
        {/each}
      </div>

      <span
        bind:this={nowLine}
        aria-hidden="true"
        class="bg-run pointer-events-none absolute top-[26px] bottom-0 w-0.5 -translate-x-px"
        style:left="calc(var(--labels) + (100% - var(--labels)) * {scale.now / 100})"
      ></span>
    </div>
  </div>
  <p class="text-ink-3 mt-3 text-xs">The further from now, the closer together the hours are.</p>
</section>
