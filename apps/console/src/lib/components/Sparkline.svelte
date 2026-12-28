<script lang="ts">
  // The shape of a figure over the window. Without a scale on purpose: the
  // number above it is the value, this is only where it has been.
  let {
    values,
    fromZero = false,
  }: {
    values: number[];
    /** So that small changes look small. */
    fromZero?: boolean;
  } = $props();

  const points = $derived.by(() => {
    const low = fromZero ? 0 : Math.min(...values);
    const span = Math.max(...values) - low || 1;
    return values.map((v, i) => ({
      x: 2 + (i / Math.max(1, values.length - 1)) * 96,
      y: 22 - ((v - low) / span) * 18,
    }));
  });
  const last = $derived(points.at(-1));
</script>

<svg width="100" height="26" viewBox="0 0 100 26" aria-hidden="true">
  <polyline
    points={points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}
    fill="none"
    stroke="var(--ink-2)"
    stroke-width="1.5"
    stroke-linejoin="round"
    stroke-linecap="round"
  />
  {#if last}<circle cx={last.x} cy={last.y} r="2.5" fill="var(--ink-2)" />{/if}
</svg>
