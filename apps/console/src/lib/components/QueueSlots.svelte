<script lang="ts">
  // How full a queue is. A square is one slot and always the same size, filled when a
  // run holds it, then a ring per run waiting for one. More slots than fit in a row are
  // one bar, as wide as a full row, with the count where the rings would be. A queue
  // without a limit has no slots to draw.
  import { count } from "$lib/format";

  let {
    used,
    total = null,
    waiting = 0,
    stuck = false,
    counted = true,
  }: {
    used: number;
    /** null when there is no limit, or none that DBOS knows of. */
    total?: number | null;
    waiting?: number;
    stuck?: boolean;
    /** Whether to write the count beside a bar. */
    counted?: boolean;
  } = $props();

  // On whole pixels, so that every edge is sharp.
  const SIZE = 9;
  const STEP = 11;
  const SQUARES_AT_MOST = 10;
  const RINGS_AT_MOST = 11;
  const FULL_ROW = SQUARES_AT_MOST * STEP - (STEP - SIZE);

  // More run than one worker takes when there are several workers.
  const slots = $derived(total === null ? null : Math.max(total, used));
  const rings = $derived(Math.min(RINGS_AT_MOST, waiting));
  /** Of a bar. One run among many still shows, and so does one free slot. */
  const filled = (n: number, of: number) =>
    n === 0 || n === of ? n && FULL_ROW : Math.min(FULL_ROW - 2, Math.max(2, Math.round((n / of) * FULL_ROW)));
</script>

<span
  title={slots === null ? undefined : `${count(used)} of ${count(slots)} slots taken`}
  class="text-ink-3 flex flex-none items-center gap-1.5 text-xs whitespace-nowrap tabular-nums"
>
  {#if slots !== null && slots > SQUARES_AT_MOST}
    <span class="bg-line-2 flex-none overflow-hidden rounded-[2.5px]" style:width="{FULL_ROW}px" style:height="{SIZE}px">
      <span class="bg-run block h-full" style:width="{filled(used, slots)}px"></span>
    </span>
    {#if counted}<span>{count(used)} of {count(slots)}<span class="sr-only"> slots</span></span>{/if}
  {:else}
    {#if slots !== null}
      <svg width={slots * STEP - (STEP - SIZE)} height={SIZE} aria-hidden="true" class="flex-none">
        {#each { length: slots } as _, i (i)}
          <rect
            x={i * STEP + 0.75}
            y="0.75"
            width={SIZE - 1.5}
            height={SIZE - 1.5}
            rx="1.75"
            fill={i < used ? "var(--run)" : "none"}
            stroke={i < used ? "var(--run)" : "var(--ink-3)"}
            stroke-width="1.5"
          />
        {/each}
      </svg>
    {/if}
    {#if rings > 0}
      <svg width={rings * 9 - 1.5} height="7.5" aria-hidden="true" class="flex-none">
        {#each { length: rings } as _, i (i)}
          <circle
            cx={i * 9 + 3.75}
            cy="3.75"
            r="3"
            fill="none"
            stroke={stuck ? "var(--warn)" : "var(--ink-3)"}
            stroke-width="1.5"
          />
        {/each}
      </svg>
    {/if}
  {/if}
</span>
