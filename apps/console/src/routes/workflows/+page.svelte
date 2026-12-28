<script lang="ts">
  import { page } from "$app/state";
  import type { Overview } from "$lib/api";
  import Loading from "$lib/components/Loading.svelte";
  import Page from "$lib/components/Page.svelte";
  import RangeControl, { RANGE_LABELS } from "$lib/components/RangeControl.svelte";
  import Redirect from "$lib/components/Redirect.svelte";
  import Words from "$lib/components/Words.svelte";
  import WorkflowTable from "$lib/components/WorkflowTable.svelte";
  import { parseRange, runsHref, workflowsHref } from "$lib/links";
  import { useChannel } from "$lib/realtime";
  import { routeUrl } from "$lib/route-url";
  import { indexStory } from "$lib/workflow-story";

  const search = $derived(routeUrl(page.url).searchParams);
  const range = $derived(parseRange(search.get("range")));
  // This used to be the list of runs, and could be asked for those of one queue.
  const queue = $derived(search.get("queue_name"));

  const channel = useChannel<Overview>("overview", () => (queue === null ? { range } : null));
  const overview = $derived(channel.data);
  const said = $derived(overview ? indexStory(overview) : null);
</script>

<Page title="Workflows">
  {#if queue !== null}
    <Redirect to={runsHref({ queue })} />
  {:else if overview && said}
    <div class="flex flex-wrap items-start justify-between gap-x-[72px] gap-y-6">
      <div class="max-w-[720px] min-w-0">
        <h1 class="text-[30px]/9 font-semibold tracking-[-.025em] text-balance sm:text-[34px]/10">
          {said.title}
        </h1>
        <p class="text-ink-2 mt-3 text-base/[25px] text-pretty wrap-anywhere"><Words words={said.text} /></p>
      </div>
      <RangeControl {range} href={workflowsHref} />
    </div>
    {#if overview.names.length > 0}
      <div class="mt-7 transition-opacity {channel.stale ? 'opacity-50' : ''}" aria-busy={channel.stale}>
        <WorkflowTable
          names={overview.names}
          range={overview.range}
          trendLabel={RANGE_LABELS[overview.range].long}
        />
      </div>
    {/if}
  {:else}
    <Loading error={channel.error} />
  {/if}
</Page>
