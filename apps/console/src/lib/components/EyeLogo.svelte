<script lang="ts">
  // An eye built like the slots on the queues page: the top lid is filled, the
  // bottom lid is free, and the iris is a larger slot whose hole is the pupil.
  // Squares are 4 px with 1 px between them, so every edge is on a whole pixel.
  const LIDS = [
    "..###..",
    ".#...#.",
    "#.....#",
    ".o...o.",
    "..ooo..",
  ];
  const squares = LIDS.flatMap((row, y) =>
    [...row].flatMap((c, x) => (c === "." ? [] : [{ x: x * 5, y: y * 5, free: c === "o" }])),
  );
</script>

<svg width="34" height="24" viewBox="0 0 34 24" aria-hidden="true" class="flex-none">
  {#each squares as { x, y, free }, i (i)}
    {#if free}
      <rect x={x + 0.5} y={y + 0.5} width="3" height="3" rx="0.5" fill="none" stroke="var(--ink)" />
    {:else}
      <rect {x} {y} width="4" height="4" rx="1" fill="var(--ink)" />
    {/if}
  {/each}
  <rect
    x="13.5"
    y="8.5"
    width="7"
    height="7"
    rx="0.1"
    fill="none"
    stroke="var(--brand)"
    stroke-width="3"
  />
</svg>
