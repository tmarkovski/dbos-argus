<script lang="ts">
  import { page as route } from "$app/state";
  import type { Live, WorkflowPage } from "$lib/api";
  import { attention } from "$lib/attention";
  import { clock } from "$lib/clock.svelte";
  import Glyph from "$lib/components/Glyph.svelte";
  import Loading from "$lib/components/Loading.svelte";
  import Page from "$lib/components/Page.svelte";
  import RangeControl, { RANGE_LABELS } from "$lib/components/RangeControl.svelte";
  import Redirect from "$lib/components/Redirect.svelte";
  import Section from "$lib/components/Section.svelte";
  import Stat from "$lib/components/Stat.svelte";
  import Words from "$lib/components/Words.svelte";
  import FailedRuns from "$lib/components/workflow/FailedRuns.svelte";
  import RunColumns from "$lib/components/workflow/RunColumns.svelte";
  import TypicalRun from "$lib/components/workflow/TypicalRun.svelte";
  import VersionStrips from "$lib/components/workflow/VersionStrips.svelte";
  import { count } from "$lib/format";
  import { parseRange, runHref, runsHref, workflowHref } from "$lib/links";
  import { IN_RANGE } from "$lib/overview";
  import { useChannel } from "$lib/realtime";
  import { routeUrl } from "$lib/route-url";
  import { cameFrom, figures, ranFor, story } from "$lib/workflow-story";

  // Runs used to live at this address, so it can still be the ID of one.
  const name = $derived(route.params.id ?? "");
  const search = $derived(routeUrl(route.url).searchParams);
  const range = $derived(parseRange(search.get("range")));

  const channel = useChannel<WorkflowPage>("workflow-page", () => ({ name, range }));
  const liveChannel = useChannel<Live>("live");
  const workflow = $derived(channel.data?.name === name ? channel.data : null);
  const none = $derived(channel.ready && !channel.stale && channel.data === null);

  let isRun = $state<boolean | null>(null);
  $effect(() => {
    const id = name;
    isRun = null;
    if (!none) return;
    void fetch(`api/workflows/${encodeURIComponent(id)}`)
      .then((r) => r.ok)
      .catch(() => false)
      .then((found) => {
        if (id === name) isRun = found;
      });
  });

  const trouble = $derived(
    attention({ overview: null, live: liveChannel.data, activity: null, now: clock.now }).filter(
      (a) => a.workflow === name,
    ),
  );
  const said = $derived(workflow ? story(workflow, trouble, clock.now) : null);
  const origin = $derived(workflow ? cameFrom(workflow) : null);

  const VERSIONS = 3;
</script>

{#snippet head(title: string)}
  <nav aria-label="Breadcrumb" class="text-ink-3 flex flex-wrap gap-x-2 text-[13px]/5">
    <a href="#/workflows/" class="text-ink-2">Workflows</a>
    <span aria-hidden="true">/</span>
    <span class="code text-ink wrap-anywhere">{name}</span>
  </nav>
  <h1
    class="mt-3 text-[30px]/9 font-semibold tracking-[-.025em] text-balance wrap-anywhere sm:text-[34px]/10"
  >
    {title}
  </h1>
{/snippet}

{#snippet ranges()}
  <RangeControl {range} href={(r) => workflowHref(name, r)} />
{/snippet}

<Page title={name}>
  {#if workflow && said}
    <div class="flex flex-wrap justify-between gap-x-[72px] gap-y-8">
      <div class="max-w-[600px] min-w-0 flex-[1_1_440px] max-sm:basis-full">
        {@render head(said.title)}
        <p class="text-ink-2 mt-3 text-base/[25px] text-pretty wrap-anywhere">
          <Words words={said.text} />
          {#if said.action}<a href={said.action.href} class="quiet-link text-ink">{said.action.label}</a>{/if}
        </p>
        {#each said.also as item (item.id)}
          <p class="mt-3 flex gap-2.5">
            <span class="flex pt-[3px]"><Glyph kind={item.kind} /></span>
            <span class="min-w-0">
              <span class="font-semibold">{item.title}.</span>
              <span class="text-ink-2">{item.detail}</span>
              <a href={item.action.href} class="quiet-link whitespace-nowrap">{item.action.label}</a>
            </span>
          </p>
        {/each}
        {#if origin}
          <p class="text-ink-3 mt-3 text-[13px]/5"><Words words={origin} /></p>
        {/if}
      </div>
      <div class="max-w-[760px] min-w-0 flex-[1_1_560px] max-sm:basis-full">
        <div class="mb-6 flex sm:justify-end">{@render ranges()}</div>
        <div class="flex flex-wrap gap-x-7 gap-y-6">
          {#each figures(workflow) as figure (figure.label)}<Stat {...figure} />{/each}
        </div>
      </div>
    </div>

    <div class="transition-opacity {channel.stale ? 'opacity-50' : ''}" aria-busy={channel.stale}>
      <div class="mt-10"><RunColumns page={workflow} /></div>
      <div class="mt-12 flex flex-wrap gap-x-10 gap-y-12">
        <div class="min-w-0 flex-[3_1_600px] max-sm:basis-full">
          <Section title="A typical run" note={workflow.steps.length > 0 ? "Thin line reaches the p95" : ""}>
            <TypicalRun page={workflow} />
          </Section>
        </div>
        <div class="min-w-0 flex-[2_1_420px] max-sm:basis-full">
          <Section
            title={workflow.versions.length > 0 ? "By version" : "How long they took"}
            note={workflow.versions.length > VERSIONS
              ? `The newest ${VERSIONS} of ${workflow.versions.length}`
              : workflow.runs.some((r) => ranFor(r) !== null)
                ? "One dot per finished run"
                : ""}
          >
            <VersionStrips page={workflow} most={VERSIONS} />
          </Section>
        </div>
      </div>
      {#if workflow.failures.length > 0}
        <div class="mt-[52px]">
          <Section title="Failed runs">
            {#snippet aside()}
              <a
                href={runsHref({ name, range, show: "failed" })}
                class="quiet-link text-ink-2 text-[13px]"
              >
                {workflow.failures.length < workflow.stats.failed
                  ? `The last ${count(workflow.failures.length)} of ${count(workflow.stats.failed)}`
                  : `${count(workflow.stats.failed)} in ${IN_RANGE[workflow.range].replace("the last ", "")}`}
              </a>
            {/snippet}
            <FailedRuns runs={workflow.failures} />
          </Section>
        </div>
      {/if}
    </div>
  {:else if none && isRun === true}
    <Redirect to={runHref(name, search.get("view") === "graph" ? "graph" : null)} />
  {:else if none && isRun === false}
    <div class="flex flex-wrap items-start justify-between gap-x-[72px] gap-y-8">
      <div class="max-w-[600px] min-w-0">
        {@render head(`No runs in ${IN_RANGE[range]}`)}
        <p class="text-ink-2 mt-3 text-base/[25px] text-pretty">
          Nothing by this name was started in that time.
          {#if range !== "30d"}
            <a href={workflowHref(name, "30d")} class="quiet-link">Look at the {RANGE_LABELS["30d"].long.toLowerCase()}</a>
          {/if}
        </p>
      </div>
      {@render ranges()}
    </div>
  {:else}
    <Loading error={channel.error} />
  {/if}
</Page>
