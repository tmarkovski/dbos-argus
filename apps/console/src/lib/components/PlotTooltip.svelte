<script lang="ts">
  // Floats beside a point of a plot and stays within the plot's width. The parent
  // has to be positioned.
  import type { Snippet } from "svelte";

  let {
    x,
    y,
    within,
    below = false,
    children,
  }: {
    /** Pixels from the plot's top left corner. */
    x: number;
    y: number;
    /** How wide the plot is. */
    within: number;
    /** Keep it under the point even where there is room above. */
    below?: boolean;
    children: Snippet;
  } = $props();

  let width = $state(0);
  let height = $state(0);
  const GAP = 16;

  const left = $derived.by(() => {
    if (x + GAP + width <= within) return x + GAP;
    if (x - GAP - width >= 0) return x - GAP - width;
    return Math.max(0, Math.min(within - width, x - width / 2));
  });
  const top = $derived(!below && y - height - 8 >= -24 ? y - height - 8 : y + 14);
</script>

<div
  role="status"
  bind:offsetWidth={width}
  bind:offsetHeight={height}
  class="bg-panel shadow-lift pointer-events-none absolute z-20 max-w-80 rounded-[9px] px-3.5 py-2.5 whitespace-nowrap"
  style:left="{left}px"
  style:top="{top}px"
  style:visibility={width === 0 ? "hidden" : undefined}
>
  {@render children()}
</div>
