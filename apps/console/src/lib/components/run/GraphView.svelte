<script lang="ts">
  // Hands out what moves the canvas. Only a component inside the canvas can get at it.
  import { useSvelteFlow } from "@xyflow/svelte";

  let { flow = $bindable() }: { flow: ReturnType<typeof useSvelteFlow> | null } = $props();
  flow = useSvelteFlow();
</script>
