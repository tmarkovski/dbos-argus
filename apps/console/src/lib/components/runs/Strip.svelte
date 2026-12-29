<script lang="ts">
  // A tick for every start over a window, with a dashed line per deploy.
  let {
    times,
    deploys,
    since,
    until,
    failed = false,
  }: {
    times: number[];
    deploys: [string, number][];
    since: number;
    until: number;
    failed?: boolean;
  } = $props();

  const x = (ms: number) => (1000 * (ms - since)) / (until - since);
  const inside = (ms: number) => ms >= since && ms <= until;
  const ticks = $derived(times.filter(inside).map((t) => `M${x(t).toFixed(1)} 4V19`).join(""));
</script>

<svg
  viewBox="0 0 1000 20"
  preserveAspectRatio="none"
  role="img"
  aria-label="When they started"
  class="block h-5 w-full overflow-visible"
>
  <path d="M0 19.5H1000" stroke="var(--line-2)" vector-effect="non-scaling-stroke" />
  {#each deploys.filter(([, at]) => inside(at)) as [version, at] (version)}
    <path
      d="M{x(at).toFixed(0)} -3V20"
      stroke="var(--ink-3)"
      stroke-dasharray="3 3"
      vector-effect="non-scaling-stroke"
    />
  {/each}
  <path
    d={ticks}
    stroke={failed ? "var(--fail)" : "var(--bar-2)"}
    stroke-width={failed ? 3 : times.length > 100 ? 1.5 : 2}
    vector-effect="non-scaling-stroke"
  />
</svg>
