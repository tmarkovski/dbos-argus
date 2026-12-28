<script lang="ts">
  import type { FailedRun } from "$lib/api";
  import { clock } from "$lib/clock.svelte";
  import { duration, shortId, when } from "$lib/format";
  import { runHref } from "$lib/links";
  import { statusGlyph, statusWord } from "$lib/runs";
  import Glyph from "../Glyph.svelte";

  let { runs }: { runs: FailedRun[] } = $props();

  const now = $derived(clock.now);
  const why = (run: FailedRun) =>
    run.status === "MAX_RECOVERY_ATTEMPTS_EXCEEDED"
      ? "Started too many times"
      : run.message || run.error_type || "No error message";
</script>

{#snippet rerun(run: FailedRun)}
  {#if run.rerun_id !== null}
    <a href={runHref(run.rerun_id)} title={run.rerun_id} class="inline-flex max-w-full items-center gap-[7px]">
      <Glyph kind={statusGlyph(run.rerun_status)} size={13} />
      <span class="sr-only">{statusWord(run.rerun_status)}: </span>
      <span class="code truncate text-[12.5px]">{shortId(run.rerun_id)}</span>
    </a>
  {/if}
{/snippet}

<table
  aria-label="Failed runs"
  class="w-full table-fixed border-separate border-spacing-0 tabular-nums [&_td]:truncate [&_td]:pr-4 [&_td:last-child]:pr-0 [&_th]:pr-4 [&_th]:text-left"
>
  <thead class="text-ink-3 text-xs max-md:sr-only [&_th]:h-[38px] [&_th]:font-medium">
    <tr class="*:border-line *:border-b *:whitespace-nowrap">
      <th scope="col" class="w-[14%] max-lg:w-[24%] max-md:w-auto">Run</th>
      <th scope="col" class="w-[18%] max-lg:hidden">Input</th>
      <th scope="col" class="w-[9%] max-lg:w-[14%] max-md:hidden">Started</th>
      <th scope="col" class="w-[8%] max-lg:w-[11%] max-md:hidden">Ran for</th>
      <th scope="col" class="w-[16%] max-lg:w-[23%] max-md:hidden">Stopped at</th>
      <th scope="col" class="max-md:hidden">Error</th>
      <th scope="col" class="w-[14%] max-lg:hidden">Reran as</th>
    </tr>
  </thead>
  <tbody class="[&_td]:h-11 [&_td]:border-b [&_th]:h-11 [&_th]:border-b">
    {#each runs as run (run.workflow_id)}
      <tr class="hover:bg-sunk/60">
        <th scope="row" class="font-medium max-md:py-2.5">
          <a href={runHref(run.workflow_id)} title={run.workflow_id} class="code block truncate text-[12.5px]">
            {shortId(run.workflow_id)}<span class="text-ink-2 font-normal md:hidden"
              >{run.label === null ? "" : `(${run.label})`}</span
            >
          </a>
          <!-- A phone has room for one column, so the others go under the ID. -->
          <span class="block text-[13px]/[19px] font-normal md:hidden">
            <span class="text-ink-2 line-clamp-2 wrap-anywhere">{why(run)}</span>
            <span class="text-ink-3 block text-xs/[18px]">
              {when(run.created_ms, now)}, after {duration(run.duration_ms)}{#if run.stopped_at !== null}{" "}at
                <span class="code">{run.stopped_at}</span>{/if}
            </span>
          </span>
          {#if run.rerun_id !== null}
            <span class="text-ink-3 mt-0.5 flex items-center gap-1.5 text-xs font-normal lg:hidden">
              Reran as {@render rerun(run)}
            </span>
          {/if}
        </th>
        <td class="code text-ink-2 !text-[12.5px] max-lg:hidden" title={run.label}>{run.label ?? "…"}</td>
        <td class="max-md:hidden">{when(run.created_ms, now)}</td>
        <td class="max-md:hidden">{duration(run.duration_ms)}</td>
        <td class="max-md:hidden {run.stopped_at === null ? 'text-ink-3' : 'code !text-[12.5px]'}" title={run.stopped_at}>
          {run.stopped_at ?? "No step"}
        </td>
        <td class="text-ink-2 max-md:hidden !whitespace-normal" title={why(run)}>
          <span class="line-clamp-2 text-[13px]/[17px] wrap-anywhere">{why(run)}</span>
        </td>
        <td class="max-lg:hidden">
          {#if run.rerun_id !== null}{@render rerun(run)}{:else}<span class="text-ink-3">No</span>{/if}
        </td>
      </tr>
    {/each}
  </tbody>
</table>
