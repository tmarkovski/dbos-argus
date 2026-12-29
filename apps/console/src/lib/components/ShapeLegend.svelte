<script lang="ts">
  import { SHAPE_LOOK } from "./Shape.svelte";

  const KEYS = [
    ["k", "Working"],
    ["h", "Waiting"],
    ["q", "Queued"],
    ["f", "Failed"],
    ["r", "Still running"],
  ] as const;
</script>

<div class="text-ink-2 flex flex-wrap gap-x-5 gap-y-1 text-[13px]">
  {#each KEYS as [kind, label] (kind)}
    <span class="flex items-center gap-[7px]">
      <span class="relative h-3 w-5"><span class="absolute w-full {SHAPE_LOOK[kind]}"></span></span>
      {label}
    </span>
  {/each}
</div>
