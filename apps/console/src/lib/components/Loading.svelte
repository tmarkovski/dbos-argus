<script lang="ts">
  // Stands in for a screen without data yet. Says something only when that takes
  // longer than a glance, or when it won't come at all.
  import Glyph from "./Glyph.svelte";

  let { error = null }: { error?: string | null } = $props();

  let slow = $state(false);
  $effect(() => {
    const timer = setTimeout(() => (slow = true), 800);
    return () => clearTimeout(timer);
  });
</script>

<div class="text-ink-2 flex min-h-[60vh] items-start gap-2.5 pt-2" role="status">
  {#if error}
    <span class="flex pt-[3px]"><Glyph kind="fail" /></span>
    <span class="min-w-0">
      <span class="text-ink block font-semibold">This couldn’t be loaded</span>
      <span class="break-words">{error}</span>
    </span>
  {:else if slow}
    <span class="flex pt-[3px]"><Glyph kind="wait" /></span>Loading…
  {/if}
</div>
