<script lang="ts">
  // What most runs do, step by step, from the medians of those that succeeded.
  import type { WorkflowPage } from "$lib/api";
  import { count, duration } from "$lib/format";
  import { axisTicks } from "$lib/folded-axis";
  import { typicalRun } from "$lib/workflow-plots";

  let { page }: { page: WorkflowPage } = $props();

  let width = $state(0);
  const typical = $derived(typicalRun(page.steps, page.range));
  const ticks = $derived(typical ? axisTicks(typical.axis, width || 320) : []);
  const folds = $derived(typical?.axis.stretches.filter((s) => s.kind === "folded") ?? []);
  const succeeded = $derived(page.runs.filter((r) => r.status === "SUCCESS").length);

  const ORDINAL = ["", "1st", "2nd", "3rd"];
  const ALIGN = { start: undefined, middle: "translateX(-50%)", end: "translateX(-100%)" };
</script>

{#if typical}
  <table class="w-full table-fixed border-separate border-spacing-0 tabular-nums">
    <thead class="text-ink-3 text-xs [&_th]:h-[38px] [&_th]:font-medium">
      <tr class="*:border-line *:border-b *:whitespace-nowrap">
        <th scope="col" class="w-[26%] text-left max-sm:w-[46%]">Step</th>
        <th scope="col" class="text-left">
          <span class="relative block h-4" bind:clientWidth={width}>
            <span class="sr-only">When it happens</span>
            {#each ticks as tick (tick.x)}
              <span
                aria-hidden="true"
                class="absolute whitespace-nowrap"
                style:left="{tick.x}%"
                style:transform={ALIGN[tick.align]}
                >{tick.align === "end" ? duration(typical.axis.until) : tick.label}</span
              >
            {/each}
          </span>
        </th>
        <th scope="col" class="w-[13%] pl-4 text-right max-sm:w-[20%]">Median</th>
        <th scope="col" class="w-[13%] pl-4 text-right max-sm:hidden">p95</th>
        <th scope="col" class="w-[10%] pl-4 text-right max-sm:hidden">Failed</th>
      </tr>
    </thead>
    <tbody>
      {#each typical.rows as row (row.step.name + row.nth)}
        {@const { step } = row}
        {@const rare = step.runs < 0.9 * succeeded}
        <tr class="*:border-line *:h-11 *:border-b">
          <th scope="row" class="pr-4 text-left font-medium max-sm:pr-2">
            <span class="block truncate text-[12.5px]/4 {row.code ? 'code' : ''}" title={row.name}>
              {#if row.href}<a href={row.href}>{row.name}</a>{:else}{row.name}{/if}{#if row.nth}<span
                  class="text-ink-3 ml-1.5 font-sans text-xs font-normal"
                  >{ORDINAL[row.nth] ?? `${row.nth}th`}</span
                >{/if}
            </span>
            {#if rare || step.failed > 0}
              <span class="text-ink-3 block truncate text-[11.5px]/4 font-normal {rare ? '' : 'sm:hidden'}">
                {#if rare}in {count(step.runs)} of {count(succeeded)} runs{/if}{#if step.failed > 0}<span
                    class="text-fail sm:hidden">{rare ? ", " : ""}{count(step.failed)} failed</span
                  >{/if}
              </span>
            {/if}
          </th>
          <td>
            <span class="relative block h-11">
              {#each folds as fold (fold.from)}
                <span
                  class="bg-fold absolute inset-y-0"
                  style:left="{fold.from}%"
                  style:width="{fold.to - fold.from}%"
                ></span>
              {/each}
              {#if !row.wait && row.tail > row.to}
                <span
                  class="bg-bar-2 absolute top-[20.5px] h-[3px]"
                  style:left="{row.to}%"
                  style:width="{row.tail - row.to}%"
                ></span>
              {/if}
              <span
                class="absolute top-3.5 h-4 min-w-[3px] rounded-[2.5px] {row.wait ? 'hatch' : 'bg-bar'}"
                style:left="{Math.min(row.from, 99)}%"
                style:width="{row.to - row.from}%"
              ></span>
            </span>
          </td>
          <td class="pl-4 text-right whitespace-nowrap">{duration(step.p50_ms)}</td>
          <td class="text-ink-2 pl-4 text-right whitespace-nowrap max-sm:hidden">{duration(step.p95_ms)}</td>
          <td
            class="pl-4 text-right max-sm:hidden {step.failed > 0 ? 'text-fail font-semibold' : 'text-ink-3'}"
          >
            {count(step.failed)}
          </td>
        </tr>
      {/each}
    </tbody>
  </table>
{:else}
  <p class="text-ink-2 pt-4">
    {succeeded === 0 ? "No run has succeeded yet." : "Its runs have no steps on record."}
  </p>
{/if}
