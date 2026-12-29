<script lang="ts" module>
  import type { Segment } from "$lib/api";

  export const SHAPE_LOOK: Record<Segment[0], string> = {
    k: "top-0 h-full rounded-[2px] bg-bar shadow-[inset_-1px_0_0_var(--canvas)]",
    f: "top-0 h-full rounded-[2px] bg-fail",
    r: "top-0 h-full rounded-[2px] bg-run",
    h: "hatch top-0 h-full rounded-[2px]",
    q: "dashes top-1/2 h-0.5 -translate-y-1/2",
  };
</script>

<script lang="ts">
  // What a run did from start to end, on its own scale: queued, working, waiting,
  // failed. Shows proportions; the numbers stand beside it.
  let { shape, height = 16 }: { shape: Segment[]; height?: number } = $props();
</script>

<span class="relative block" style:height="{height}px" aria-hidden="true">
  {#each shape as [kind, left, width], i (i)}
    <span class="absolute {SHAPE_LOOK[kind]}" style:left="{left}%" style:width="{width}%"></span>
  {/each}
</span>
