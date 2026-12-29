<script lang="ts">
  import type { Activity, Live } from "$lib/api";
  import { attention } from "$lib/attention";
  import { clock } from "$lib/clock.svelte";
  import Loading from "$lib/components/Loading.svelte";
  import NowBoard from "$lib/components/overview/NowBoard.svelte";
  import RunningVersion from "$lib/components/overview/RunningVersion.svelte";
  import Page from "$lib/components/Page.svelte";
  import RangeControl from "$lib/components/RangeControl.svelte";
  import { count } from "$lib/format";
  import { nowHref, overviewHref } from "$lib/links";
  import { useChannel } from "$lib/realtime";

  const liveChannel = useChannel<Live>("live");
  const activityChannel = useChannel<Activity>("activity", () => ({ range: "24h" }));
  const live = $derived(liveChannel.data);

  const headline = $derived.by(() => {
    if (!live) return "";
    const parts = [
      [live.running + live.suspended, "running"],
      [live.enqueued, "queued"],
      [live.delayed, "set for later"],
    ] as const;
    const some = parts.filter(([n]) => n > 0).map(([n, what]) => `${count(n)} ${what}`);
    return some.join(", ") || "Nothing is running or queued";
  });

  /** The two things most worth knowing. */
  const summary = $derived.by(() => {
    const [first, second] = attention({ overview: null, live, activity: null, now: clock.now });
    if (!first) return "Nothing is stuck, and nothing takes longer than it usually does.";
    return `${first.title}. ${first.detail}${second ? ` ${second.title}.` : ""}`;
  });
</script>

<Page title="Now">
  {#if !live}
    <Loading error={liveChannel.error} />
  {:else}
    <div class="flex flex-wrap items-start justify-between gap-x-16 gap-y-6">
      <div class="max-w-[720px] flex-[1_1_480px]">
        <RunningVersion {live} />
        <h1 class="text-[30px]/9 font-semibold tracking-[-.025em] sm:text-[34px]/10">{headline}</h1>
        <p class="text-ink-2 mt-2.5 text-base/[25px] text-pretty wrap-anywhere">{summary}</p>
      </div>
      <RangeControl range={null} href={overviewHref} now={nowHref} />
    </div>
    <div class="mt-[34px]">
      <NowBoard {live} activity={activityChannel.data} />
    </div>
  {/if}
</Page>
