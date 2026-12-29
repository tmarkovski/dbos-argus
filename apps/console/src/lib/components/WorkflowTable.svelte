<script lang="ts">
  import type { NameStats, Range } from "$lib/api";
  import { count, duration, wholePercent } from "$lib/format";
  import { workflowHref } from "$lib/links";
  import TrendBars from "./TrendBars.svelte";

  let {
    names,
    range,
    trendLabel,
    focus = null,
    pick = undefined,
  }: {
    names: NameStats[];
    range: Range;
    /** What the bars cover. */
    trendLabel: string;
    focus?: string | null;
    /** With it, a click on a name points out its runs instead of leaving. */
    pick?: (name: string) => void;
  } = $props();

  // One scale for all rows: half a decade below the quickest to above the slowest.
  const scale = $derived.by(() => {
    const quickest = Math.min(...names.map((n) => n.stats.duration_p50_ms ?? Infinity));
    const slowest = Math.max(...names.map((n) => n.stats.duration_p95_ms ?? 0));
    const low = Math.log(Math.max(1, Math.min(quickest * 0.6, 200)));
    const high = Math.log(Math.max(slowest * 1.4, 60_000));
    return (ms: number) => (100 * (Math.log(Math.max(1, ms)) - low)) / (high - low);
  });
  const guides = $derived(
    (
      [
        [10, "10 ms"],
        [100, "100 ms"],
        [1_000, "1 s"],
        [10_000, "10 s"],
        [60_000, "1 min"],
        [600_000, "10 min"],
        [3_600_000, "1 h"],
        [36_000_000, "10 h"],
      ] as const
    )
      .map(([ms, label]) => ({ x: scale(ms), label }))
      .filter((g) => g.x > 3 && g.x < 97),
  );
</script>

<div class="overflow-x-auto">
  <table class="w-full min-w-[820px] table-fixed border-separate border-spacing-0 tabular-nums">
    <thead class="text-ink-3 text-xs [&_th]:h-[38px] [&_th]:px-3.5 [&_th]:font-medium">
      <tr class="*:border-line *:border-b *:whitespace-nowrap">
        <th scope="col" class="w-[23%] !pl-0 text-left">Workflow</th>
        <th scope="col" class="w-[8%] text-right">Runs</th>
        <th scope="col" class="w-[12%] text-left">{trendLabel}</th>
        <th scope="col" class="w-[11%] text-right">Failed</th>
        <th scope="col" class="w-[9%] text-right">Median</th>
        <th scope="col" class="w-[11%] text-right">p95</th>
        <th scope="col" class="w-[26%] !pr-3 text-left">
          <span class="relative block h-4">
            <span class="sr-only">Median to p95</span>
            {#each guides as guide (guide.label)}
              <span
                aria-hidden="true"
                class="absolute -translate-x-1/2"
                style:left="{guide.x}%">{guide.label}</span
              >
            {/each}
          </span>
        </th>
      </tr>
    </thead>
    <tbody class="[&_td]:px-3.5">
      {#each names as { name, stats, started_trend, failed_trend } (name)}
        {@const on = name !== null && focus === name}
        {@const done = stats.succeeded + stats.failed}
        {@const [p50, p95] = [stats.duration_p50_ms, stats.duration_p95_ms]}
        <tr class="*:border-line *:h-11 *:border-b">
          <th scope="row" class="pr-3.5 text-left font-medium">
            <span class="code flex items-baseline gap-3 text-[13px]">
              {#if name === null}
                <span class="text-ink-3">unnamed</span>
              {:else if pick}
                <button
                  type="button"
                  aria-pressed={on}
                  onclick={() => pick(name)}
                  title={name}
                  class="h-11 min-w-0 truncate font-medium hover:underline hover:underline-offset-4 {on
                    ? 'underline decoration-2 underline-offset-4'
                    : ''}"
                >
                  {name}
                </button>
                {#if on}
                  <a href={workflowHref(name, range)} class="quiet-link text-ink-2 font-sans text-xs">
                    Open
                  </a>
                {/if}
              {:else}
                <a href={workflowHref(name, range)} title={name} class="block truncate leading-[44px]">
                  {name}
                </a>
              {/if}
            </span>
          </th>
          <td class="text-right">{count(stats.started)}</td>
          <td><TrendBars values={started_trend} failed={failed_trend} /></td>
          <td class="text-right whitespace-nowrap">
            {#if stats.failed > 0}
              <span class="text-fail font-semibold">{count(stats.failed)}</span>
              <span class="text-ink-3 ml-1">{wholePercent(stats.failed, done)}</span>
            {:else}
              <span class="text-ink-3">0</span>
            {/if}
          </td>
          <td class="text-right whitespace-nowrap">{duration(p50)}</td>
          <td class="text-ink-2 text-right whitespace-nowrap">{duration(p95)}</td>
          <td class="!pr-3">
            {#if p50 !== null && p95 !== null}
              <svg width="100%" height="44" class="block overflow-visible" aria-hidden="true">
                {#each guides as guide (guide.label)}
                  <line x1="{guide.x}%" x2="{guide.x}%" y1="0" y2="44" stroke="var(--line)" />
                {/each}
                <line
                  x1="{scale(p50)}%"
                  x2="{scale(p95)}%"
                  y1="22"
                  y2="22"
                  stroke="var(--bar-2)"
                  stroke-width="5"
                  stroke-linecap="round"
                />
                <circle cx="{scale(p50)}%" cy="22" r="4.5" fill="var(--ink)" />
              </svg>
            {:else}
              <span class="text-ink-3">{stats.active > 0 ? "Not finished yet" : "None succeeded"}</span>
            {/if}
          </td>
        </tr>
      {/each}
    </tbody>
  </table>
</div>
