<script lang="ts" module>
  import { RANGES, type Range } from "$lib/api";

  export const RANGE_LABELS: Record<Range, { short: string; long: string }> = {
    "1h": { short: "1 h", long: "Last hour" },
    "24h": { short: "24 h", long: "Last 24 hours" },
    "7d": { short: "7 d", long: "Last 7 days" },
    "30d": { short: "30 d", long: "Last 30 days" },
  };
</script>

<script lang="ts">
  // Links, so that a range can be bookmarked and the back button undoes it.
  let {
    range,
    href,
    now = undefined,
  }: {
    /** null when "Now" is what is on screen. */
    range: Range | null;
    href: (range: Range) => string;
    /** Where "Now" leads, on the pages that have it. */
    now?: string;
  } = $props();

  const item =
    "flex h-9 items-center rounded-[7px] px-3.5 font-medium whitespace-nowrap hover:no-underline";
  const on = "bg-panel text-ink shadow-[0_0_0_1px_var(--line-2)]";
  const off = "text-ink-2 hover:text-ink";
</script>

<div
  role="group"
  aria-label="Time range"
  class="bg-sunk flex w-fit rounded-[10px] p-[3px] text-[13px]"
>
  {#if now}
    <a href={now} aria-current={range === null ? "true" : undefined} class="{item} {range === null ? on : off}">
      Now
    </a>
  {/if}
  {#each RANGES as r (r)}
    <a
      href={href(r)}
      aria-label={RANGE_LABELS[r].long}
      aria-current={r === range ? "true" : undefined}
      data-sveltekit-noscroll
      class="{item} {r === range ? on : off}"
    >
      {RANGE_LABELS[r].short}
    </a>
  {/each}
</div>
