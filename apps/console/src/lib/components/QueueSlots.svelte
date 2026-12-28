<script lang="ts">
  // How full a queue is: a square per slot, filled when a run holds it, then a
  // ring per run waiting for one.
  let {
    used,
    total = null,
    waiting = 0,
    stuck = false,
    size = 10.5,
    gap = 3.5,
    max = 10,
    outline = "var(--line-2)",
  }: {
    used: number;
    /** null when there is no limit, or none that DBOS knows of. */
    total?: number | null;
    waiting?: number;
    stuck?: boolean;
    size?: number;
    gap?: number;
    /** Squares and rings there is room for. */
    max?: number;
    /** Of the free slots. */
    outline?: string;
  } = $props();

  const squares = $derived(Math.min(max, total ?? used));
  const filled = $derived(total !== null && total > max ? Math.ceil((used / total) * max) : used);
  const step = $derived(size + gap);
  const rings = $derived(Math.min(max + 1, waiting));
  const ringsAt = $derived(squares > 0 ? squares * step + 8 : 0);
  const width = $derived(Math.max(1, rings > 0 ? ringsAt + rings * 9 : squares * step));
  const height = $derived(size + 1.5);
</script>

<svg {width} {height} viewBox="0 0 {width} {height}" aria-hidden="true" class="max-w-full flex-none">
  {#each { length: squares } as _, i (i)}
    <rect
      x={i * step + 0.75}
      y="0.75"
      width={size}
      height={size}
      rx="2.4"
      fill={i < filled ? "var(--run)" : "none"}
      stroke={i < filled ? "var(--run)" : outline}
      stroke-width="1.5"
    />
  {/each}
  {#each { length: rings } as _, i (i)}
    <circle
      cx={ringsAt + i * 9 + 4}
      cy={height / 2}
      r="3"
      fill="none"
      stroke={stuck ? "var(--warn)" : "var(--ink-3)"}
      stroke-width="1.5"
    />
  {/each}
</svg>
