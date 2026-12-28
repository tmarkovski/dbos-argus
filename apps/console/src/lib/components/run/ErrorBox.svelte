<script lang="ts">
  // Why something failed, in a line or two. What DBOS stored is behind a button, for it
  // mostly says the same.
  import Stored from "./Stored.svelte";

  let {
    type,
    message,
    url,
    state: version = "",
  }: {
    type: string;
    message: string | null;
    /** Where to get it as stored. */
    url: string | null;
    state?: string;
  } = $props();

  let open = $state(false);
</script>

<div class="bg-fail-soft rounded-lg px-3.5 py-3 text-sm/5">
  <span class="block font-semibold wrap-anywhere">{type}</span>
  {#if message}
    <span class="code mt-0.5 block max-h-60 overflow-auto text-xs/[18px] wrap-anywhere whitespace-pre-wrap"
      >{message}</span
    >
  {/if}
  {#if url}
    <button
      type="button"
      aria-expanded={open}
      onclick={() => (open = !open)}
      class="quiet-link text-ink-2 mt-1.5 text-xs">{open ? "Hide the stored error" : "Show the stored error"}</button
    >
  {/if}
</div>
{#if open && url}<div class="mt-2"><Stored small title="Error" {url} field="error" state={version} /></div>{/if}
