<script lang="ts">
  // Everything about one queue: why its runs wait, who has the slots, and where its
  // runs come from.
  import type { Activity, Live } from "$lib/api";
  import { atWhen, capitalize, count, duration, plural } from "$lib/format";
  import { runHref, runsHref, workflowHref } from "$lib/links";
  import { IN_RANGE } from "$lib/overview";
  import { waitDots } from "$lib/queue-plots";
  import {
    entries,
    INTERNAL_QUEUE,
    otherSettings,
    partitionLimit,
    queueNames,
    queueNotes,
    queueWord,
    slotsInWords,
    sources,
    type QueueLine,
  } from "$lib/queue-story";
  import { partitionSlots } from "$lib/queues";
  import Glyph from "../Glyph.svelte";
  import QueueSlots from "../QueueSlots.svelte";
  import NoteBox from "./NoteBox.svelte";

  let { line, activity, live, now }: { line: QueueLine; activity: Activity; live: Live; now: number } = $props();

  const NAMES_AT_MOST = 3;
  const PARTITIONS_AT_MOST = 8;

  const names = $derived(queueNames(line, activity, live));
  // "And 1 more" would take as much room as the name itself.
  const shown = $derived(names.length === NAMES_AT_MOST + 1 ? names : names.slice(0, NAMES_AT_MOST));
  const notes = $derived(queueNotes(line, activity, live, now));
  const list = $derived(entries(line, live, now));
  const from = $derived(sources(line, activity, activity.range));
  const past = $derived(line.past);
  const dots = $derived(waitDots(past?.waits ?? []));
  const limits = $derived(line.limits);
  const limit = $derived(line.slots.total ?? line.slots.perWorker);
  const total = $derived(limit === null ? null : Math.max(limit, line.slots.used));
  const partitions = $derived(line.live?.partitions ?? []);
  const rate = $derived(
    limits?.rate_limit_max && limits.rate_limit_period_sec
      ? { max: limits.rate_limit_max, period: duration(limits.rate_limit_period_sec * 1000) }
      : null,
  );
  const thinned = $derived((past?.taken ?? 0) > (past?.waits.length ?? 0));

  const heading = "mt-5 mb-1.5 text-[13px] font-semibold";
</script>

<div class="text-ink-2 flex items-center gap-2 text-[13px]"><Glyph kind={line.glyph} />{queueWord(line)}</div>
<h2 class="code mt-2 text-base/[22px] font-semibold wrap-anywhere">{line.name}</h2>
<p class="text-ink-3 mt-0.5 text-xs/[18px]">
  {#if line.name === INTERNAL_QUEUE}
    DBOS’s own, for schedules without a queue, forks and runs it starts again
  {:else if names.length > 0}
    {#each shown as name, i (name)}{i > 0 ? ", " : ""}<a
        href={workflowHref(name, activity.range)}
        class="code quiet-link text-ink-2 wrap-anywhere">{name}</a
      >{/each}{names.length > shown.length ? ` and ${count(names.length - shown.length)} more` : ""}
  {:else if past?.last_used_ms == null}
    No run in the last 30 days
  {:else}
    No run in {IN_RANGE[activity.range]}. The last was queued {atWhen(past.last_used_ms, now)}.
  {/if}
</p>

{#each notes as note (note.title)}<NoteBox {note} />{/each}

<h3 class={heading}>Slots</h3>
<div class="text-ink-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]/[19px]">
  {#if total !== null && total <= 20}
    <QueueSlots used={line.slots.used} {total} size={8.5} max={20} outline="var(--ink-3)" />
  {/if}
  <span>{slotsInWords(line)}</span>
</div>
{#if limits === null && line.name !== INTERNAL_QUEUE}
  <p class="text-ink-2 mt-1 text-[13px]/[19px]">It’s declared in code, so its limits aren’t in the database.</p>
{:else if otherSettings(limits)}
  <p class="text-ink-2 mt-1 text-[13px]/[19px]">{otherSettings(limits)}</p>
{/if}
{#if rate}
  {@const busiest = past?.busiest_period ?? null}
  <p class="text-ink-2 mt-2.5 text-[13px]/[19px]">
    At most {plural(rate.max, "start")} every {rate.period}.
    {#if busiest !== null}The busiest {rate.period} had {count(busiest)}.{/if}
  </p>
  {#if busiest !== null}
    <span class="bg-sunk mt-1.5 block h-1.5 rounded-full">
      <span class="bg-run block h-1.5 rounded-full" style:width="{Math.min(100, (100 * busiest) / rate.max)}%"></span>
    </span>
  {/if}
{/if}

{#if partitions.length > 0}
  <h3 class={heading}>By partition</h3>
  {#if partitionLimit(limits)}
    <p class="text-ink-2 mb-1 text-[13px]/[19px]">{partitionLimit(limits)}</p>
  {/if}
  <ul>
    {#each partitions.slice(0, PARTITIONS_AT_MOST) as p (p.key)}
      {@const slots = line.live ? partitionSlots(line.live, p.key) : line.slots}
      {@const own = limits?.partition_concurrency ?? limits?.partition_worker_concurrency ?? null}
      <li class="flex min-h-6 items-center gap-3 text-xs">
        <span class="code w-20 truncate" title={p.key}>{p.key}</span>
        <QueueSlots
          used={own === null ? 0 : slots.used}
          total={own === null ? null : Math.max(own, slots.used)}
          waiting={p.waiting}
          stuck={line.backlog?.stuck}
          size={8.5}
          outline="var(--ink-3)"
        />
        <span class="text-ink-3 ml-auto whitespace-nowrap tabular-nums">
          {p.waiting > 0 ? `${count(p.waiting)} waiting` : `${count(p.running)} running`}
        </span>
      </li>
    {/each}
  </ul>
  {#if partitions.length > PARTITIONS_AT_MOST}
    <p class="text-ink-3 mt-1 text-xs">and {plural(partitions.length - PARTITIONS_AT_MOST, "more partition")}</p>
  {/if}
{/if}

{#if list.entries.length > 0}
  <h3 class={heading}>{list.title}</h3>
  <ol>
    {#each list.entries as entry (entry.id)}
      <li>
        <a
          href={runHref(entry.id)}
          class="border-line hover:bg-sunk/70 flex items-baseline gap-2.5 border-t py-[5px] text-xs/[17px] hover:no-underline"
        >
          <span class="text-ink-3 w-3.5 flex-none tabular-nums">
            {#if entry.kind === "running"}
              <svg width="12" height="12" viewBox="0 0 14 14" role="img" aria-label="Running" class="inline-block -translate-y-px">
                <circle
                  cx="7"
                  cy="7"
                  r="5.4"
                  fill="none"
                  stroke={entry.late ? "var(--warn)" : "var(--run)"}
                  stroke-width="2.6"
                />
              </svg>
            {:else}{entry.place ?? ""}{/if}
          </span>
          <span class="min-w-0 flex-1">
            <span class="code block truncate" title={entry.label}>{entry.label}</span>
            <span class="text-ink-3 block wrap-anywhere">{entry.note}</span>
          </span>
          <span class="font-medium whitespace-nowrap tabular-nums">{entry.time}</span>
        </a>
      </li>
    {/each}
  </ol>
  {#if list.more > 0}
    <p class="text-ink-3 mt-1.5 ml-6 text-xs">
      <a href={runsHref({ queue: line.name, show: "unfinished" })} class="quiet-link">and {count(list.more)} more</a>
    </p>
  {/if}
{/if}

{#if past && past.waits.length > 0}
  <h3 class={heading}>How long runs waited</h3>
  <svg
    role="img"
    aria-label="{thinned ? 'Dots spread like the runs' : 'One dot for each run'} in {IN_RANGE[
      activity.range
    ]}, by how long it waited"
    viewBox="0 0 1000 34"
    preserveAspectRatio="none"
    fill="none"
    class="block h-[34px] w-full overflow-visible"
  >
    {#each dots.ticks as tick (tick.label)}
      <path d="M{tick.x * 10} 0V34" stroke="var(--line)" vector-effect="non-scaling-stroke" />
    {/each}
    <path
      d={dots.path}
      stroke="var(--dot)"
      stroke-width="4.5"
      stroke-linecap="round"
      vector-effect="non-scaling-stroke"
      opacity=".75"
    />
  </svg>
  <div aria-hidden="true" class="text-ink-3 relative mt-1 h-[18px] text-xs tabular-nums">
    {#each dots.ticks as tick (tick.label)}
      <span
        class="absolute whitespace-nowrap"
        style:left={tick.x > 96 ? undefined : `${tick.x}%`}
        style:right={tick.x > 96 ? "0" : undefined}
        style:transform={tick.x > 96 ? undefined : "translateX(-50%)"}>{tick.label}</span
      >
    {/each}
  </div>
  <p class="text-ink-2 mt-1 text-[13px]/[19px]">
    Usually {duration(past.wait_p50_ms)}. 95% within {duration(past.wait_p95_ms)}.
  </p>
{/if}

{#if from.length > 0}
  <h3 class={heading}>Where its runs come from</h3>
  <ul class="text-xs/[22px]">
    {#each from as source (`${source.href}`)}
      <li class="flex justify-between gap-3">
        {#if source.href}
          <a
            href={source.href}
            data-sveltekit-noscroll={source.href.startsWith("#/queues/") || undefined}
            class="code quiet-link truncate">{source.name}</a
          >
        {:else}
          <span>{capitalize("your app")}</span>
        {/if}
        <span class="text-ink-2 tabular-nums">{count(source.count)}</span>
      </li>
    {/each}
  </ul>
{/if}

{#if past?.last_used_ms != null}
  <p class="mt-5 text-[13px]">
    <a href={runsHref({ queue: line.name, range: activity.range })} class="quiet-link">Show its runs</a>
  </p>
{/if}
