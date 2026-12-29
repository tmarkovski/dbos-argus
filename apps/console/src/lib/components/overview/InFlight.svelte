<script lang="ts">
  import type { Live, LiveRun } from "$lib/api";
  import { clock } from "$lib/clock.svelte";
  import { count, elapsed, shortId } from "$lib/format";
  import { groupBy } from "$lib/group-by";
  import { runHref, runsHref } from "$lib/links";
  import { doingInFull, isTroubled } from "$lib/runs";
  import Glyph from "../Glyph.svelte";

  let { live }: { live: Live } = $props();

  const AT_MOST = 6;

  /** Runs of one workflow that do the same thing share a row. */
  const rows = $derived.by(() => {
    const now = clock.now;
    const described = live.runs.map((run) => {
      const usual = live.usual[run.name ?? ""];
      const troubled = isTroubled(run, usual, now);
      return { run, troubled, text: doingInFull(run, usual, now) };
    });
    const groups = groupBy(described, (d) => `${d.run.name}\n${d.troubled}\n${d.text}`);
    return [...groups.values()].map((group) => ({
      ...group[0],
      others: group.length - 1,
      going: elapsed(now - Math.min(...group.map((d) => d.run.started_ms))),
    }));
  });
  const running = $derived(live.running + live.suspended);

  const href = (run: LiveRun, others: number) =>
    others === 0 ? runHref(run.workflow_id) : runsHref({ name: run.name, show: "unfinished" });
</script>

{#if rows.length === 0}
  <p class="text-ink-2 pt-4">Nothing is running.</p>
{:else}
  <ul class="-mx-3 mt-1.5 flex flex-col gap-0.5">
    {#each rows.slice(0, AT_MOST) as { run, others, troubled, text, going } (run.workflow_id)}
      <li>
        <a
          href={href(run, others)}
          class="hover:bg-sunk flex gap-3 rounded-lg px-3 py-2.5 hover:no-underline"
        >
          <span class="flex pt-[3px]"><Glyph kind={troubled ? "warn" : "run"} /></span>
          <span class="min-w-0 flex-1">
            <span class="flex items-baseline gap-2">
              <span class="code max-w-[70%] truncate text-[13px] font-medium">
                {run.name ?? "unnamed"}
              </span>
              <span class="code text-ink-3 min-w-0 flex-1 truncate text-xs">
                {shortId(run.workflow_id)}{others > 0 ? ` and ${others} more` : ""}
              </span>
              <span class="font-medium tabular-nums">{going}</span>
            </span>
            <span class="text-ink-2 block text-[13px]/[19px] text-pretty">{text}</span>
          </span>
        </a>
      </li>
    {/each}
  </ul>
  {#if rows.length > AT_MOST}
    <a href={runsHref({ show: "unfinished" })} class="quiet-link text-ink-2 mt-2 inline-block leading-8">
      All {count(running)} running
    </a>
  {/if}
{/if}
