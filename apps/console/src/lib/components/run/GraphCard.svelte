<script lang="ts">
  // One run, or several of a kind that were started together.
  import type { NodeProps } from "@xyflow/svelte";
  import { ranFor, type Run } from "$lib/family";
  import { count, duration, plural, soFar, when } from "$lib/format";
  import {
    GROUP_HEAD,
    GROUP_ROW,
    HEAD,
    MESSAGE_GAP,
    stripOf,
    STRIP,
    type GroupCard,
    type MoreCard,
    type RunCard,
  } from "$lib/graph";
  import { statusGlyph, statusWord } from "$lib/runs";
  import Glyph from "../Glyph.svelte";
  import Shape from "../Shape.svelte";
  import { getGraph } from "./graph-context";

  let { id }: NodeProps = $props();

  const graph = getGraph();
  const card = $derived(graph.card(id));
  const { now, selected } = $derived(graph);

  const picked = (run: Run) => selected.run === run.id;

  /** How a group went, in the corner of its card. */
  function outcome(runs: Run[]): string {
    const failed = runs.filter((r) => r.failed).length;
    const live = runs.filter((r) => r.live).length;
    if (failed + live === 0) {
      return runs.every((r) => r.record.status === "SUCCESS") ? "All succeeded" : "None failed";
    }
    return [failed > 0 ? `${count(failed)} failed` : "", live > 0 ? `${count(live)} not done` : ""]
      .filter(Boolean)
      .join(", ");
  }
  const took = (run: Run) => {
    const ms = ranFor(run, now);
    if (ms === null) return "queued";
    return run.live ? soFar(ms) : duration(ms);
  };
  /** `46 more steps`, `88 more runs`, `50 more steps, 30 runs`. */
  const leftOut = ({ steps, runs }: { steps: number; runs: number }) =>
    steps === 0
      ? plural(runs, "more run")
      : plural(steps, "more step") + (runs > 0 ? `, ${plural(runs, "run")}` : "");
  const shell = "bg-panel absolute inset-x-0 top-0 rounded-[10px] text-left";
  const ring = (on: boolean) =>
    on ? "shadow-[0_0_0_2px_var(--brand)]" : "shadow-[0_0_0_1px_var(--line-2)]";
</script>

{#snippet runCard(c: RunCard)}
  {@const { run } = c}
  <div class="{shell} {ring(picked(run))}" style:height="{c.height}px">
    <button
      type="button"
      aria-pressed={picked(run)}
      title="{run.id}, {statusWord(run.record.status).toLowerCase()}"
      onclick={() => graph.select({ run: run.id, step: null })}
      class="hover:bg-sunk/60 block w-full rounded-t-[10px] px-3.5 text-left"
      style:height="{HEAD + STRIP}px"
    >
      <span class="flex items-center gap-2" style:height="{HEAD}px">
        <Glyph kind={statusGlyph(run.record.status)} />
        <span class="code min-w-0 flex-1 truncate text-[12.5px] font-semibold">
          {run.name}{#if run.record.label !== null}<span class="text-ink-2 font-normal">({run.record.label})</span
            >{/if}
        </span>
      </span>
      <Shape shape={stripOf(run, now)} height={8} />
    </button>
    {#each c.lines as line (line.key)}
      {#if line.kind === "more"}
        <button
          type="button"
          onclick={() => graph.open(run.id)}
          class="text-ink-3 hover:text-ink block w-full px-3.5 text-left text-xs"
          style:height="{c.lineHeight}px">{leftOut(line)}</button
        >
      {:else}
        {@const { item } = line}
        {@const [child] = item.children}
        {@const on = picked(run) && item.step !== null && selected.step === item.step.function_id}
        <button
          type="button"
          aria-pressed={on}
          onclick={() =>
            graph.select(
              child && item.children.length === 1
                ? { run: child.id, step: null }
                : { run: run.id, step: item.step?.function_id ?? null },
            )}
          class="flex w-full items-center justify-between gap-2.5 px-3.5 text-left text-xs {on
            ? 'bg-brand-soft'
            : 'hover:bg-sunk/60'} {child ? 'text-ink font-medium' : 'text-ink-2'}"
          style:height="{c.lineHeight}px"
        >
          <span class="min-w-0 truncate {item.code ? 'code' : ''} {item.live && !child ? 'text-run font-medium' : ''}">
            {item.name}{item.children.length > 1 ? ` × ${count(item.children.length)}` : ""}
          </span>
          <span class="text-ink flex items-center gap-1.5 whitespace-nowrap tabular-nums">
            {#if item.failed && !child}<Glyph kind="fail" size={12} />{/if}{item.took}
          </span>
        </button>
      {/if}
    {:else}
      <span class="text-ink-3 flex items-center px-3.5 text-xs" style:height="{c.lineHeight}px">
        {run.began === null ? "Not started yet" : "No steps recorded"}
      </span>
    {/each}
    {#if c.error}
      <span class="border-line mx-3.5 mt-1 block border-t pt-[7px]">
        <span class="code text-fail line-clamp-2 text-[11.5px]/[18px] wrap-anywhere">{c.error}</span>
      </span>
    {/if}
    {#if c.published.length > 0}
      <span class="border-line text-ink-2 mx-3.5 mt-2 block border-t pt-2 text-xs">
        {#each c.published as entry (entry.key)}
          <span class="flex h-[22px] items-center gap-2 whitespace-nowrap">
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" class="flex-none">
              {#if entry.stream}
                <path d="M1.5 0v10M5 0v10M8.5 0v10" stroke="currentColor" stroke-width="1.6" />
              {:else}
                <path d="M5 .9 9.1 5 5 9.1.9 5z" fill="none" stroke="currentColor" stroke-width="1.4" />
              {/if}
            </svg>
            <span class="code max-w-[45%] min-w-16 truncate">{entry.key}</span>
            <span class="min-w-0 truncate">{entry.text}</span>
          </span>
        {/each}
        {#if c.hidden > 0}
          <span class="text-ink-3 flex h-[22px] items-center">{count(c.hidden)} more</span>
        {/if}
      </span>
    {/if}
  </div>
  {#if c.message}
    <svg
      width="12"
      height={MESSAGE_GAP}
      class="text-warn absolute left-1/2 -ml-1.5"
      style:top="{c.height}px"
      aria-hidden="true"
    >
      <path d="M6 {MESSAGE_GAP}V8" stroke="currentColor" stroke-width="2" stroke-dasharray="5 4" />
      <path d="M1.5 10 6 1l4.5 9z" fill="currentColor" />
    </svg>
    <button
      type="button"
      onclick={() => graph.select({ run: run.id, step: null })}
      class="border-warn absolute inset-x-0 rounded-[10px] border-[1.5px] border-dashed px-3 py-[11px] text-left text-xs/[18px]"
      style:top="{c.height + MESSAGE_GAP}px"
      style:height="{c.full - c.height - MESSAGE_GAP}px"
    >
      <span class="flex items-center gap-2 text-[13px]/5">
        <Glyph kind="mail" class="text-warn" />
        <span class="min-w-0 flex-1 truncate {c.message.latest.topic === null ? '' : 'code font-semibold'}">
          {c.message.latest.topic ?? "No topic"}
        </span>
        <span class="text-ink-2 text-xs whitespace-nowrap tabular-nums">
          {when(Date.parse(c.message.latest.created_at), now)}, not read
        </span>
      </span>
      <span class="code text-ink-2 mt-1.5 line-clamp-2 wrap-anywhere">{c.message.text}</span>
    </button>
    {#if c.message.others > 0}
      <span
        class="bg-warn-soft text-warn-ink absolute right-3 -mt-2.5 rounded-full px-2 text-xs/5"
        style:top="{c.height + MESSAGE_GAP}px">{count(c.message.others)} more</span
      >
    {/if}
  {/if}
{/snippet}

{#snippet groupCard(c: GroupCard)}
  <div class="{shell} {ring(false)} px-1.5" style:height="{c.height}px">
    <span class="flex items-center justify-between gap-2 px-2 text-[12.5px]" style:height="{GROUP_HEAD}px">
      <span class="code min-w-0 truncate font-semibold">
        {c.name} <span class="text-ink-2 font-normal">× {count(c.runs.length)}</span>
      </span>
      <span class="text-ink-3 text-xs whitespace-nowrap">{outcome(c.runs)}</span>
    </span>
    {#each c.rows as row (row.run.id)}
      {@const { run } = row}
      {@const on = picked(run)}
      <button
        type="button"
        aria-pressed={on}
        title="{run.id}, {statusWord(run.record.status).toLowerCase()}"
        onclick={() => graph.select({ run: run.id, step: null })}
        class="block w-full rounded-md text-left {on ? 'bg-brand-soft' : 'hover:bg-sunk/60'}"
        style:height="{row.height}px"
      >
        <span class="flex items-center gap-2.5 px-2 text-xs" style:height="{GROUP_ROW}px">
          <span class="code w-[104px] truncate {run.failed ? 'font-semibold' : ''}">
            {run.record.label ?? run.id}
          </span>
          <span class="relative h-2.5 flex-1">
            <span
              class="absolute inset-y-0 left-0 rounded-[2.5px] {run.failed
                ? 'bg-fail'
                : run.live
                  ? 'bg-run'
                  : 'bg-bar-2'}"
              style:width="max({run.began === null ? 0 : 2}px, {(100 * (ranFor(run, now) ?? 0)) / c.longest}%)"
            ></span>
          </span>
          {#if run.failed}<Glyph kind="fail" size={13} />{/if}
          <span class="min-w-10 text-right whitespace-nowrap tabular-nums">{took(run)}</span>
        </span>
        {#if row.note}
          <span class="code text-ink-2 line-clamp-2 px-2 text-[11.5px]/[17px] wrap-anywhere">{row.note}</span>
        {/if}
      </button>
    {/each}
    {#if c.rows.length < c.runs.length}
      <button
        type="button"
        onclick={() => graph.open(c.id)}
        class="text-ink-3 hover:text-ink block px-2 text-xs"
        style:height="{GROUP_ROW}px">{count(c.runs.length - c.rows.length)} more</button
      >
    {/if}
  </div>
{/snippet}

{#snippet moreCard(c: MoreCard)}
  <button
    type="button"
    onclick={() => graph.open(c.id)}
    class="{shell} {ring(false)} text-ink-2 hover:text-ink px-3.5 text-[12.5px]"
    style:height="{c.height}px"
  >
    {count(c.runs.length)} more <span class="code">{c.name}</span>
  </button>
{/snippet}

{#if card}
  <div class="relative" style:width="{card.width}px" style:height="{card.full}px">
    {#if card.kind === "run"}
      {@render runCard(card)}
    {:else if card.kind === "group"}
      {@render groupCard(card)}
    {:else}
      {@render moreCard(card)}
    {/if}
  </div>
{/if}
