<script lang="ts">
  import { page } from "$app/state";
  import type { Activity, Live } from "$lib/api";
  import { clock } from "$lib/clock.svelte";
  import Loading from "$lib/components/Loading.svelte";
  import RunningVersion from "$lib/components/overview/RunningVersion.svelte";
  import Page from "$lib/components/Page.svelte";
  import Chart from "$lib/components/queues/Chart.svelte";
  import QueuePane from "$lib/components/queues/QueuePane.svelte";
  import SchedulePane from "$lib/components/queues/SchedulePane.svelte";
  import RangeControl from "$lib/components/RangeControl.svelte";
  import Stat from "$lib/components/Stat.svelte";
  import Words from "$lib/components/Words.svelte";
  import { parseRange, queuesHref } from "$lib/links";
  import { figures, INTERNAL_QUEUE, queueLines, screenStory } from "$lib/queue-story";
  import { useChannel } from "$lib/realtime";
  import { routeUrl } from "$lib/route-url";
  import { scheduleLines } from "$lib/schedule-story";

  const search = $derived(routeUrl(page.url).searchParams);
  const range = $derived(parseRange(search.get("range")));

  const liveChannel = useChannel<Live>("live", () => ({}));
  const activityChannel = useChannel<Activity>("activity", () => ({ range }));
  const live = $derived(liveChannel.data);
  const activity = $derived(activityChannel.data);
  const now = $derived(clock.now);

  const queues = $derived(live && activity ? queueLines(live, activity, now) : []);
  const schedules = $derived(activity ? scheduleLines(activity, now) : []);
  const said = $derived(activity ? screenStory(queues, schedules, activity, now) : null);
  const stats = $derived(live && activity ? figures(queues, schedules, live, activity) : []);

  /** What the address asks for, or whatever needs a look the most. */
  const picked = $derived.by(() => {
    const [queue, schedule] = [search.get("queue"), search.get("schedule")];
    const asked =
      queues.find((q) => q.name === queue) ??
      (queue === null ? schedules.find((s) => s.name === schedule) : undefined);
    return asked ?? queues[0] ?? schedules[0];
  });
  const missing = $derived.by(() => {
    if (!live || !activity) return null;
    const [queue, schedule] = [search.get("queue"), search.get("schedule")];
    if (queue !== null) return queues.some((q) => q.name === queue) ? null : { kind: "queue", name: queue };
    if (schedule === null || schedules.some((s) => s.name === schedule)) return null;
    return { kind: "schedule", name: schedule };
  });

  const shownRange = $derived(activity?.range ?? range);
  const selected = $derived(
    !picked
      ? ""
      : "schedule" in picked
        ? queuesHref({ schedule: picked.name }, shownRange)
        : queuesHref({ queue: picked.name }, shownRange),
  );
  /** The queue that a schedule's runs go to, and the schedules of a queue. */
  const related = $derived.by(() => {
    if (!picked) return [];
    if ("schedule" in picked) {
      return [queuesHref({ queue: picked.schedule.queue_name ?? INTERNAL_QUEUE }, shownRange)];
    }
    return schedules
      .filter((s) => (s.schedule.queue_name ?? INTERNAL_QUEUE) === picked.name)
      .map((s) => queuesHref({ schedule: s.name }, shownRange));
  });

  let pane = $state<HTMLElement>();
  let chartHeight = $state(0);
  let innerHeight = $state(900);
  // Beside a chart that goes on for long, the pane scrolls by itself.
  const long = $derived(chartHeight > innerHeight * 1.3);
  function onselect() {
    // On a narrow screen it is below the chart.
    requestAnimationFrame(() => {
      if (pane && pane.getBoundingClientRect().top > window.innerHeight - 80) {
        pane.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });
  }

  const inRange = (r: typeof range) =>
    queuesHref({ queue: search.get("queue"), schedule: search.get("schedule") }, r);
</script>

<svelte:window bind:innerHeight />

<Page title="Queues and schedules">
  {#if live && activity && said}
    <div class="flex flex-wrap items-start justify-between gap-x-[72px] gap-y-8">
      <div class="max-w-[600px] min-w-0 flex-[1_1_440px] max-sm:basis-full">
        <RunningVersion {live} />
        <h1 class="text-[30px]/9 font-semibold tracking-[-.025em] text-balance sm:text-[34px]/10">
          {said.title}
        </h1>
        <p class="text-ink-2 mt-3 text-base/[25px] text-pretty wrap-anywhere"><Words words={said.text} /></p>
      </div>
      <div class="max-w-[760px] min-w-0 flex-[1_1_560px] max-sm:basis-full">
        <div class="mb-6 flex sm:justify-end"><RangeControl {range} href={inRange} /></div>
        <div class="flex flex-wrap gap-x-7 gap-y-6">
          {#each stats as figure (figure.label)}<Stat {...figure} fromZero />{/each}
        </div>
      </div>
    </div>

    {#if picked}
      <div
        class="mt-9 flex flex-wrap gap-7 transition-opacity {activityChannel.stale ? 'opacity-50' : ''}"
        aria-busy={activityChannel.stale}
      >
        <div bind:clientHeight={chartHeight} class="min-w-0 flex-[3_1_760px] self-start max-[800px]:basis-full">
          <Chart {queues} {schedules} {activity} {now} {selected} {related} {onselect} />
        </div>
        <aside
          bind:this={pane}
          aria-label="Selected {'schedule' in picked ? 'schedule' : 'queue'}"
          class="bg-panel max-w-full min-w-0 flex-[1_1_320px] scroll-mt-5 self-start rounded-xl px-[22px] pt-5 pb-6 shadow-[0_0_0_1px_var(--line)] max-sm:basis-full min-[1172px]:sticky min-[1172px]:top-5 {long
            ? 'min-[1172px]:max-h-[calc(100vh-40px)] min-[1172px]:overflow-y-auto'
            : ''}"
        >
          {#if missing}
            <p class="text-ink-2 mb-4 text-[13px]/[19px]">
              There is no {missing.kind} called <span class="code text-ink text-xs wrap-anywhere">{missing.name}</span
              >. This is the one that needs a look the most.
            </p>
          {/if}
          {#if "schedule" in picked}
            <SchedulePane schedule={picked.schedule} glyph={picked.glyph} {activity} {now} />
          {:else}
            <QueuePane line={picked} {activity} {live} {now} />
          {/if}
        </aside>
      </div>
    {/if}
  {:else}
    <Loading error={activityChannel.error ?? liveChannel.error} />
  {/if}
</Page>
