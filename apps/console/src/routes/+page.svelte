<script lang="ts">
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import type { Activity, Live, Overview } from "$lib/api";
  import { attention, calm, type Attention } from "$lib/attention";
  import { clock } from "$lib/clock.svelte";
  import AttentionList from "$lib/components/overview/AttentionList.svelte";
  import InFlight from "$lib/components/overview/InFlight.svelte";
  import NextHour from "$lib/components/overview/NextHour.svelte";
  import QueueList from "$lib/components/overview/QueueList.svelte";
  import RunField from "$lib/components/overview/RunField.svelte";
  import RunningVersion from "$lib/components/overview/RunningVersion.svelte";
  import VersionList from "$lib/components/overview/VersionList.svelte";
  import Loading from "$lib/components/Loading.svelte";
  import Page from "$lib/components/Page.svelte";
  import RangeControl, { RANGE_LABELS } from "$lib/components/RangeControl.svelte";
  import Section from "$lib/components/Section.svelte";
  import Stat from "$lib/components/Stat.svelte";
  import WorkflowTable from "$lib/components/WorkflowTable.svelte";
  import { count, InWords } from "$lib/format";
  import { nowHref, overviewHref, parseRange, queuesHref, runsHref, workflowsHref } from "$lib/links";
  import { figures, IN_RANGE } from "$lib/overview";
  import { overviewRange } from "$lib/overview-range.svelte";
  import { useChannel } from "$lib/realtime";
  import { routeUrl } from "$lib/route-url";
  import { upcoming } from "$lib/upcoming";

  const asked = $derived(routeUrl(page.url).searchParams.get("range"));
  const range = $derived(parseRange(asked, overviewRange.current));
  // The address always ends up naming the range, so that the back button undoes
  // a choice instead of landing on the remembered one.
  $effect(() => {
    if (asked === range) overviewRange.current = range;
    else void goto(overviewHref(range), { replaceState: true, noScroll: true, keepFocus: true });
  });
  const overviewChannel = useChannel<Overview>("overview", () => ({ range }));
  const liveChannel = useChannel<Live>("live");
  const activityChannel = useChannel<Activity>("activity", () => ({ range: "24h" }));

  const overview = $derived(overviewChannel.data);
  const live = $derived(liveChannel.data);
  const input = $derived({ overview, live, activity: activityChannel.data, now: clock.now });
  const items = $derived(attention(input));
  const headline = $derived(items.at(0) ?? null);
  const rest = $derived(items.slice(1));
  const quiet = $derived(calm(input, IN_RANGE[overview?.range ?? range]));

  const WORKFLOWS = 12;
  const VERSIONS = 3;

  // What the plot points out: a workflow, and which item asked for it if one did.
  let focus = $state<{ workflow: string; item: string | null } | null>(null);
  let plot = $state<HTMLElement>();

  function pick(workflow: string, item: string | null) {
    const again = focus?.workflow === workflow && focus.item === item;
    focus = again ? null : { workflow, item };
    // Bring the plot back into view, except where that would take away what was
    // just opened.
    if (!again && window.matchMedia("(min-width: 768px)").matches) {
      const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      plot?.scrollIntoView({ block: "nearest", behavior: still ? "auto" : "smooth" });
    }
  }
  const pickItem = (item: Attention) => item.workflow !== null && pick(item.workflow, item.id);

  let list = $state<HTMLElement>();
</script>

<Page title="Overview">
  {#if !overview || !live}
    <Loading error={overviewChannel.error ?? liveChannel.error} />
  {:else}
    <div class="flex flex-wrap justify-between gap-x-[72px] gap-y-8">
      <div class="max-w-[600px] min-w-0 flex-[1_1_440px]">
        <RunningVersion {live} />
        <h1
          class="text-[34px]/[38px] font-semibold tracking-[-.028em] text-balance wrap-anywhere sm:text-[42px]/[46px]"
        >
          {headline?.title ?? quiet.title}
        </h1>
        <p class="text-ink-2 mt-3.5 text-base/[25px] text-pretty wrap-anywhere">
          {headline?.explanation ?? quiet.explanation}
        </p>
        {#if headline}
          <div class="mt-[22px] flex flex-wrap items-center gap-x-6 gap-y-3">
            <a
              href={headline.action.href}
              class="bg-ink text-canvas flex h-11 items-center rounded-[9px] px-[18px] font-medium hover:no-underline"
            >
              {headline.action.label}
            </a>
            {#if rest.length > 0}
              <button
                type="button"
                onclick={() => list?.scrollIntoView({ block: "start" })}
                class="text-ink-2 leading-[44px] hover:underline hover:underline-offset-3"
              >
                {InWords(rest.length)} more {rest.length === 1 ? "thing" : "things"} to look at
              </button>
            {/if}
          </div>
        {/if}
      </div>
      <div class="max-w-[760px] min-w-0 flex-[1_1_560px]">
        <div class="mb-[30px] flex sm:justify-end">
          <RangeControl {range} href={overviewHref} now={nowHref} />
        </div>
        <div class="flex flex-wrap gap-x-7 gap-y-6">
          {#each figures(overview) as figure (figure.label)}<Stat {...figure} />{/each}
        </div>
      </div>
    </div>

    <div
      bind:this={plot}
      class="mt-11 transition-opacity {overviewChannel.stale ? 'opacity-50' : ''}"
      aria-busy={overviewChannel.stale}
    >
      <RunField {overview} focus={focus?.workflow ?? null} clear={() => (focus = null)} />
    </div>

    <div
      bind:this={list}
      class="mt-12 grid grid-cols-[repeat(auto-fit,minmax(min(340px,100%),1fr))] gap-x-7 gap-y-10"
    >
      <Section
        title="Needs attention"
        note={rest.some((i) => i.workflow !== null) ? "Pick one to find its runs above" : undefined}
      >
        <AttentionList items={rest} picked={focus?.item ?? null} pick={pickItem} />
      </Section>
      <Section
        title="In flight"
        note="{count(live.running + live.suspended)} running, {count(live.enqueued)} queued"
      >
        <InFlight {live} />
      </Section>
      <Section title="Next hour">
        {#snippet aside()}
          <a href={queuesHref()} class="quiet-link text-ink-2 text-[13px]">All schedules</a>
        {/snippet}
        <NextHour events={upcoming(live, activityChannel.data, clock.now)} />
      </Section>
    </div>

    <div class="mt-[52px] flex flex-wrap gap-x-7 gap-y-12">
      <div class="min-w-0 flex-[999_1_720px]">
        <Section title="Workflows">
          {#snippet aside()}
            <a href={workflowsHref(overview.range)} class="quiet-link text-ink-2 text-[13px]">
              {overview.names.length > WORKFLOWS
                ? `${WORKFLOWS} of ${overview.names.length}, most runs first`
                : "All workflows"}
            </a>
          {/snippet}
          {#if overview.names.length > 0}
            <WorkflowTable
              names={overview.names.slice(0, WORKFLOWS)}
              range={overview.range}
              trendLabel={RANGE_LABELS[overview.range].long}
              focus={focus?.workflow}
              pick={(name) => pick(name, null)}
            />
          {:else}
            <p class="text-ink-2 pt-4">
              No runs in {IN_RANGE[overview.range]}.
              <a href={runsHref({ range: "30d" })} class="quiet-link">Look at the last 30 days</a>
            </p>
          {/if}
        </Section>
      </div>
      <div class="flex min-w-0 flex-[1_1_340px] flex-col gap-10">
        {#if live.queues.length > 0}
          <Section title="Queues">
            {#snippet aside()}
              <a href={queuesHref()} class="quiet-link text-ink-2 text-[13px]">
                {live.queues.length > 1 ? `All ${live.queues.length}, and the schedules` : "Queues and schedules"}
              </a>
            {/snippet}
            <QueueList {live} />
          </Section>
        {/if}
        {#if overview.versions.length > 0}
          <Section
            title="Versions"
            note={overview.versions.length > VERSIONS
              ? `${VERSIONS} of ${overview.versions.length}`
              : RANGE_LABELS[overview.range].long}
          >
            <VersionList versions={overview.versions.slice(0, VERSIONS)} />
          </Section>
        {/if}
      </div>
    </div>
  {/if}
</Page>
