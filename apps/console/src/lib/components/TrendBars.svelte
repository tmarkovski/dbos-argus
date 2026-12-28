<script lang="ts">
  // A dozen bars, with what failed standing in front in red.
  let {
    values,
    failed = undefined,
    width = 84,
    height = 22,
    kind = "all",
  }: {
    values: number[];
    failed?: number[];
    width?: number;
    height?: number;
    /** "failed" draws `values` in red over a baseline. */
    kind?: "all" | "failed";
  } = $props();

  const most = $derived(Math.max(1, ...values));
  const step = $derived(width / values.length);

  /** `least` keeps a lone run visible next to a busy hour. */
  function bars(heights: number[], least: number): string {
    return heights
      .map((n, i) => {
        if (n === 0) return "";
        const h = Math.max(n / most, least) * height;
        return `M${(i * step).toFixed(1)} ${height}v${(-h).toFixed(1)}h${(step * 0.77).toFixed(1)}V${height}z`;
      })
      .join("");
  }
</script>

<svg {width} {height} viewBox="0 0 {width} {height}" aria-hidden="true" class="block flex-none">
  {#if kind === "failed"}
    <path d={bars(values.map(() => (most * 1.5) / height), 0)} fill="var(--line-2)" />
    <path d={bars(values, 0.1)} fill="var(--fail)" />
  {:else}
    <path d={bars(values, 0.05)} fill="var(--bar-2)" />
    {#if failed}<path d={bars(failed, 0.1)} fill="var(--fail)" />{/if}
  {/if}
</svg>
