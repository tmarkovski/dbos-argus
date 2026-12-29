<script lang="ts">
  import { page } from "$app/state";
  import Page from "$lib/components/Page.svelte";
</script>

<Page title="Not found">
  <h1 class="text-[34px]/[40px] font-semibold tracking-[-.025em]">
    {page.status === 404 ? "There is nothing at this address" : "Something went wrong"}
  </h1>
  <p class="text-ink-2 mt-3.5 max-w-[600px] text-base/[25px]">
    {#if page.status === 404}
      The link may be from another version of Argus.
    {:else}
      {page.error?.message}
    {/if}
    <a href="#/" class="quiet-link text-ink">Go to the overview</a>
  </p>
</Page>
