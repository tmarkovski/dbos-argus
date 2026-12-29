<script lang="ts">
  import type { Snippet } from "svelte";

  let { title, children }: { title: string; children: Snippet } = $props();
</script>

<svelte:head><title>{title === "Argus" ? title : `${title} · Argus`}</title></svelte:head>

<main class="mx-auto max-w-[1600px] px-5 pt-7 pb-[72px] sm:px-8 sm:pt-9">
  {@render children()}
</main>
