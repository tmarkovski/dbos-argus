<script lang="ts">
  import type { Snippet } from "svelte";
  import Sparkline from "./Sparkline.svelte";

  let {
    label,
    value,
    note,
    trend = [],
    fromZero,
    children,
  }: {
    label: string;
    value: string;
    /** What to compare the value with. */
    note?: string;
    trend?: number[];
    fromZero?: boolean;
    children?: Snippet;
  } = $props();
</script>

<div class="flex min-w-0 flex-[1_1_136px] flex-col gap-0.5">
  <span class="text-ink-2 text-[13px]">{label}</span>
  <span class="text-[28px] leading-9 font-semibold tracking-[-.02em] whitespace-nowrap">{value}</span>
  <span class="text-ink-3 text-xs">{note ?? " "}</span>
  {#if children}
    {@render children()}
  {:else if trend.length > 1}
    <div class="mt-2"><Sparkline values={trend} {fromZero} /></div>
  {/if}
</div>
