<script lang="ts">
  import type { Snippet } from "svelte";

  let {
    title,
    note,
    id,
    aside,
    children,
  }: {
    title: string;
    note?: string;
    id?: string;
    /** In place of `note`, when it is more than text. */
    aside?: Snippet;
    children: Snippet;
  } = $props();
</script>

<section {id} class="min-w-0">
  <div class="border-line flex items-baseline justify-between gap-3 border-b pb-2.5">
    <h2 class="text-[15px] font-semibold">{title}</h2>
    {#if aside}
      {@render aside()}
    {:else if note}
      <span class="text-ink-3 text-[13px]">{note}</span>
    {/if}
  </div>
  {@render children()}
</section>
