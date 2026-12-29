<script lang="ts">
  // A value that is fetched once it is on screen.
  import { usePayloads, type Field } from "$lib/payloads.svelte";
  import Value from "./Value.svelte";

  let {
    title,
    url,
    field,
    state = "",
    small = false,
  }: { title: string; url: string; field: Field; state?: string; small?: boolean } = $props();

  const payloads = usePayloads();
  const answer = $derived(payloads.get(url, field, state));
</script>

{#await answer}
  <div class={small ? "" : "mt-5"} role="status">
    <span class="text-ink-3 text-xs">{title}</span>
    <div class="bg-sunk mt-2 h-[38px] rounded-lg"></div>
  </div>
{:then value}
  {#if value}<Value {title} {value} {small} />{/if}
{:catch error}
  <p class="text-ink-2 mt-3 text-xs/[18px]">{title} couldn’t be loaded. {error.message}</p>
{/await}
