<script lang="ts">
  // How long the runs of each version took, a dot each. How high a dot sits means
  // nothing: it only keeps them apart.
  import { goto } from "$app/navigation";
  import type { WorkflowPage } from "$lib/api";
  import { clock } from "$lib/clock.svelte";
  import { startedAt } from "$lib/field";
  import { count, duration, shortVersion, wholePercent } from "$lib/format";
  import { runHref } from "$lib/links";
  import { deployedSince } from "$lib/overview";
  import { statusWord } from "$lib/runs";
  import { dotAt, STRIP_HEIGHT, strips, type StripDot } from "$lib/workflow-plots";
  import PlotTooltip from "../PlotTooltip.svelte";

  let { page, most }: { page: WorkflowPage; most: number } = $props();

  let width = $state(0);
  const across = $derived(width || 500);
  const plot = $derived(strips(page, across, most));

  let hot = $state.raw<{ version: string | null; dot: StripDot } | null>(null);
  $effect(() => {
    void page;
    hot = null;
  });

  // A finger has no hover: the first tap shows a run, the second opens it.
  let justShown = false;
  function point(e: PointerEvent & { currentTarget: HTMLElement }, version: string | null, dots: StripDot[]) {
    const box = e.currentTarget.getBoundingClientRect();
    const dot = dotAt(dots, box.width, { x: e.clientX - box.left, y: e.clientY - box.top });
    if (e.type === "pointerdown") {
      justShown = e.pointerType === "touch" && dot?.run.workflow_id !== hot?.dot.run.workflow_id;
    }
    hot = dot && { version, dot };
  }

  const path = (dots: StripDot[]) =>
    dots.map((d) => `M${((d.x / 100) * across).toFixed(1)} ${d.y.toFixed(1)}h.01`).join("");
</script>

{#each plot.strips as strip (strip.version)}
  {@const share = strip.failed / Math.max(1, strip.dots.length)}
  <div class="border-line border-b pt-4 pb-3.5">
    <div class="flex flex-wrap justify-between gap-x-4 gap-y-1">
      <span class="min-w-0 truncate">
        {#if strip.version === null}
          <span class="font-semibold">All runs</span>
        {:else}
          <span class="code text-[13px] font-semibold" title={strip.version}>{shortVersion(strip.version)}</span>
        {/if}
        {#if strip.deployed !== null}
          <span class="text-ink-3 text-[13px]">{deployedSince(strip.deployed, clock.now)}</span>
        {/if}
      </span>
      <span class="text-ink-2 text-[13px] tabular-nums">
        {#if strip.median !== null}
          <b class="text-ink font-semibold">{duration(strip.median)}</b> median,
        {/if}
        <b class="font-semibold {share > 0.1 ? 'text-fail' : 'text-ink'}"
          >{wholePercent(strip.failed, strip.dots.length)}</b
        > failed
      </span>
    </div>
    <div
      role="presentation"
      class="relative mt-2.5 {hot?.version === strip.version ? 'cursor-pointer' : ''}"
      style:height="{STRIP_HEIGHT}px"
      bind:clientWidth={width}
      onpointermove={(e) => point(e, strip.version, strip.dots)}
      onpointerdown={(e) => point(e, strip.version, strip.dots)}
      onpointerleave={(e) => e.pointerType === "mouse" && (hot = null)}
      onclick={() => !justShown && hot && void goto(runHref(hot.dot.run.workflow_id))}
    >
      <svg
        role="img"
        aria-label="How long each run took.{strip.median === null
          ? ''
          : ` The median is ${duration(strip.median)}.`}"
        class="absolute inset-0 size-full overflow-visible"
        fill="none"
        stroke-linecap="round"
      >
        {#each plot.ticks as tick (tick.x)}
          <line x1="{tick.x}%" x2="{tick.x}%" y1="0" y2={STRIP_HEIGHT} stroke="var(--line)" />
        {/each}
        <path d={path(strip.dots.filter((d) => !d.failed))} stroke="var(--dot)" stroke-width="6" />
        <path d={path(strip.dots.filter((d) => d.failed))} stroke="var(--fail)" stroke-width="8" />
        {#if hot?.version === strip.version}
          <path d={path([hot.dot])} stroke="var(--ink)" stroke-width="13" />
          <path d={path([hot.dot])} stroke={hot.dot.failed ? "var(--fail)" : "var(--dot)"} stroke-width="9" />
        {/if}
      </svg>
      {#if strip.median !== null}
        <span
          class="bg-ink pointer-events-none absolute -inset-y-1 -ml-px w-0.5"
          style:left="{strip.medianX}%"
        ></span>
      {/if}
      {#if hot?.version === strip.version}
        {@const { run, took, x, y } = hot.dot}
        <PlotTooltip x={(x / 100) * across} {y} within={across}>
          <span class="block text-lg/6 font-semibold">{duration(took)}</span>
          <span class="text-ink-2 block text-xs/[18px]">
            {statusWord(run.status)}, created {startedAt(run.created_ms, page.range)}
          </span>
        </PlotTooltip>
      {/if}
    </div>
  </div>
{:else}
  <p class="text-ink-2 pt-4">No run has finished yet.</p>
{/each}
{#if plot.strips.length > 0}
  <div class="text-ink-3 relative mt-2 h-[18px] text-xs/[18px] tabular-nums">
    {#each plot.ticks as tick (tick.x)}
      <span
        class="absolute whitespace-nowrap"
        style:left="{tick.x}%"
        style:transform={tick.x < 2 ? undefined : tick.x > 97 ? "translateX(-100%)" : "translateX(-50%)"}
        >{tick.label}</span
      >
    {/each}
  </div>
  {#if plot.beyond > 0}
    <p class="text-ink-3 mt-1 text-right text-xs">
      {count(plot.beyond)} took longer and {plot.beyond === 1 ? "sits" : "sit"} at the end
    </p>
  {/if}
{/if}
