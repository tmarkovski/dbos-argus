<script lang="ts">
  // For addresses from before a screen moved: bookmarks and links in tickets.
  import { goto } from "$app/navigation";
  import { onMount } from "svelte";

  let { to }: { to: string } = $props();

  onMount(() => void goto(to, { replaceState: true }));
</script>
