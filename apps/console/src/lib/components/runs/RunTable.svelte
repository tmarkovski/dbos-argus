<script lang="ts">
  import { goto } from "$app/navigation";
  import type { Live, Range, RunFold, RunList, RunRow } from "$lib/api";
  import { clock } from "$lib/clock.svelte";
  import { count, shortId } from "$lib/format";
  import { runHref, workflowHref } from "$lib/links";
  import { lanes, worstWait } from "$lib/queues";
  import { foldLine, runLine, type Entry, type Line } from "$lib/run-list";
  import { isTroubled, isUnfinished, statusGlyph, statusWord } from "$lib/runs";
  import Chevron from "../Chevron.svelte";
  import Glyph from "../Glyph.svelte";
  import Shape from "../Shape.svelte";
  import Strip from "./Strip.svelte";

  let {
    label,
    columns,
    entries,
    list,
    live,
    openAll,
  }: {
    label: string;
    columns: { shape: string; took: string; note: string };
    entries: Entry[];
    list: RunList;
    live: Live | null;
    /** Show what is on a shared line too, as when a search found it. */
    openAll: boolean;
  } = $props();

  const now = $derived(clock.now);
  const waits = $derived(live ? lanes(live, now) : []);
  const waitOn = (queue: string | null) => (queue === null ? null : worstWait(waits, queue));
  const latest = $derived(new Set(live?.versions.filter((v) => v.is_latest).map((v) => v.version)));
  /** Still going, on a version that has been replaced. */
  const isOld = (version: string | null) =>
    version !== null && latest.size > 0 && !latest.has(version);

  let flipped = $state<Record<string, boolean>>({});
  const isOpen = (fold: RunFold) => flipped[fold.key] ?? openAll;

  const RINGS_AT_MOST = 14;

  /** The whole row leads to the run. The link in it is for everyone without a mouse. */
  function follow(e: MouseEvent, href: string) {
    if ((e.target as Element).closest("a, button")) return;
    if (window.getSelection()?.toString()) return;
    if (e.metaKey || e.ctrlKey) window.open(href, "_blank");
    else void goto(href);
  }

  const range = $derived<Range>(list.range);
</script>

{#snippet cells(line: Line, old: boolean, late: boolean, mono: boolean)}
  <td class="text-right font-medium {late ? 'text-warn-ink' : ''}">{line.took}</td>
  <td class="max-md:hidden">{line.started}</td>
  <td class="code !text-[12.5px] max-lg:hidden {old ? 'text-warn-ink' : 'text-ink-2'}" title={line.version}>
    {line.version}
  </td>
  <td
    class="max-md:hidden {line.strong ? 'text-ink font-medium' : 'text-ink-2'} {mono ? 'code !text-[12.5px]' : ''}"
    title={line.note}
  >
    {line.note}
  </td>
{/snippet}

{#snippet runRow(run: RunRow, nested: boolean)}
  {@const usual = list.usual[run.name ?? ""]}
  {@const going = isUnfinished(run.status)}
  {@const line = runLine(run, { usual, wait: nested ? null : waitOn(run.queue_name), now })}
  {@const troubled = isTroubled(run, usual, now) || line.strong}
  {@const href = runHref(run.workflow_id)}
  <tr class="hover:bg-sunk/60 cursor-pointer" onclick={(e) => follow(e, href)}>
    <th scope="row">
      <a {href} class="flex gap-3 hover:no-underline {nested ? 'pl-[26px]' : ''}">
        <span class="flex pt-[3px]">
          <Glyph kind={troubled ? "warn" : statusGlyph(run.status)} />
          <span class="sr-only">{statusWord(run.status)}: </span>
        </span>
        <span class="min-w-0">
          <span class="flex items-center gap-2">
            <span class="code block min-w-0 truncate text-[13px]">
              <span class="font-semibold">{run.name ?? "unnamed"}</span><span class="text-ink-2"
                >({run.label ?? "…"})</span
              >
            </span>
            {#if run.unread > 0}
              <span
                class="bg-warn-soft text-warn-ink flex flex-none items-center gap-[5px] rounded-full px-[7px] text-xs/[18px] font-medium tabular-nums"
              >
                <Glyph kind="mail" size={12} />{count(run.unread)} unread
              </span>
            {/if}
          </span>
          {#if run.matched_message}
            <span class="text-ink-2 flex items-center gap-[7px] text-xs/4">
              <Glyph kind="mail" size={12} />
              <span class="code min-w-0 truncate">{run.matched_message}</span>
            </span>
          {:else}
            <span class="text-ink-3 block truncate text-xs/4">
              {#if columns.note !== "Result"}
                <span class="md:hidden {line.strong ? 'text-ink font-medium' : ''}">{line.note}</span>
              {/if}
              <span class={columns.note === "Result" ? "" : "max-md:hidden"}>
                {shortId(run.workflow_id)}{run.user ? `, ${run.user}` : ""}{run.rerun_id
                  ? `, rerun as ${shortId(run.rerun_id)}`
                  : ""}
              </span>
            </span>
          {/if}
        </span>
      </a>
    </th>
    <td class="max-lg:hidden"><Shape shape={run.shape} /></td>
    {@render cells(
      line,
      going && isOld(run.version),
      troubled && going,
      run.status === "SUCCESS",
    )}
  </tr>
{/snippet}

{#snippet foldRow(fold: RunFold)}
  {@const wait = fold.kind === "queued" ? waitOn(fold.queue_name) : null}
  {@const line = foldLine(fold, { wait, deploys: list.deploys, now })}
  {@const open = isOpen(fold)}
  {#snippet what()}
    <span class="min-w-0">
      <span class="flex items-center gap-2">
        <span class="code truncate text-[13px] font-semibold">{fold.name ?? "unnamed"}</span>
        <span
          class="rounded-full px-[7px] text-xs/[18px] font-semibold tabular-nums {fold.kind === 'failed'
            ? 'bg-fail-soft text-fail'
            : 'bg-sunk'}">{count(fold.count)}</span
        >
      </span>
      <span class="text-ink-3 block truncate text-xs/4">
        {#if columns.note !== "Result"}
          <span class="md:hidden {line.strong ? 'text-ink font-medium' : ''}">{line.note}</span>
        {/if}
        <span class={columns.note === "Result" ? "" : "max-md:hidden"}>{line.sub}</span>
      </span>
    </span>
  {/snippet}
  <tr class="hover:bg-sunk/60">
    <th scope="row" class="!py-0">
      {#if fold.runs.length > 0}
        <button
          type="button"
          aria-expanded={open}
          onclick={() => (flipped[fold.key] = !open)}
          class="flex h-[53px] w-full items-start gap-3 pt-2 text-left"
        >
          <span class="flex w-3.5 flex-none justify-center pt-1">
            <Chevron class="transition-transform motion-reduce:transition-none {open ? 'rotate-90' : ''}" />
          </span>
          {@render what()}
        </button>
      {:else}
        <a
          href={fold.name === null ? undefined : workflowHref(fold.name, range)}
          class="flex h-[53px] items-start gap-3 pt-2 hover:no-underline"
        >
          <span class="flex pt-[3px]"><Glyph kind="ok" /></span>
          {@render what()}
        </a>
      {/if}
    </th>
    <td class="max-lg:hidden">
      {#if fold.kind === "failed" || fold.kind === "scheduled"}
        <Strip
          times={fold.times}
          deploys={list.deploys}
          since={list.since_ms}
          until={now}
          failed={fold.kind === "failed"}
        />
      {:else}
        {@const rings = Math.min(fold.count, RINGS_AT_MOST)}
        <span class="text-ink-3 flex items-center gap-1.5 text-xs">
          <svg width={rings * 14} height="12" viewBox="0 0 {rings * 14} 12" aria-hidden="true">
            {#each { length: rings } as _, i (i)}
              <circle
                cx={6 + i * 14}
                cy="6"
                r="4.6"
                fill="none"
                stroke={line.strong ? "var(--warn)" : "var(--ink-2)"}
                stroke-width="1.8"
              />
            {/each}
          </svg>
          {fold.count > rings ? `+${count(fold.count - rings)}` : ""}
        </span>
      {/if}
    </td>
    {@render cells(
      line,
      (fold.kind === "queued" || fold.kind === "delayed") && fold.versions.some(isOld),
      false,
      false,
    )}
  </tr>
  {#if open}
    {#each fold.runs as run (run.workflow_id)}{@render runRow(run, true)}{/each}
    {#if fold.count > fold.runs.length && fold.runs.length > 0}
      <tr>
        <td colspan="6" class="text-ink-3 !pl-[52px] !text-[13px]">
          {fold.kind === "failed" ? "The latest" : "The first"}
          {fold.runs.length} of {count(fold.count)}. A search finds the others.
        </td>
      </tr>
    {/if}
  {/if}
{/snippet}

<table
  aria-label={label}
  class="w-full table-fixed border-separate border-spacing-0 tabular-nums [&_td]:truncate [&_td]:pr-6 [&_td:last-child]:pr-0 [&_th]:pr-6 [&_th]:text-left [&_th]:font-normal"
>
  <thead class="text-ink-3 text-xs [&_th]:h-[34px] [&_th]:font-medium">
    <tr class="*:border-line *:border-b *:whitespace-nowrap">
      <th scope="col" class="lg:w-[35%]">Run</th>
      <th scope="col" class="w-[20%] max-lg:hidden">{columns.shape}</th>
      <th scope="col" class="w-[92px] !text-right md:w-[110px] max-md:!pr-0">{columns.took}</th>
      <th scope="col" class="w-[124px] max-md:hidden">Started</th>
      <th scope="col" class="w-24 max-lg:hidden">Version</th>
      <th scope="col" class="max-lg:w-[32%] max-md:hidden">{columns.note}</th>
    </tr>
  </thead>
  <tbody
    class="[&_td]:h-[54px] [&_td]:border-b [&_th]:h-[54px] [&_th]:border-b [&_th]:py-2 [&_th]:align-middle max-md:[&_td:nth-child(3)]:pr-0"
  >
    {#each entries as entry (entry.key)}
      {#if entry.fold}{@render foldRow(entry.fold)}{:else}{@render runRow(entry.run, false)}{/if}
    {/each}
  </tbody>
</table>
