<script lang="ts">
  // What a run did, one line per step. A step opens to show what came of it.
  import type { Run } from "$lib/family";
  import { count, duration, soFar } from "$lib/format";
  import { runHref, type Selection } from "$lib/links";
  import { stepResultUrl } from "$lib/payloads.svelte";
  import { stepItems, type StepItem } from "$lib/run-steps";
  import Glyph from "../Glyph.svelte";
  import ErrorBox from "./ErrorBox.svelte";
  import Stored from "./Stored.svelte";

  let {
    run,
    now,
    selected,
    select,
    pointed = $bindable(null),
  }: {
    run: Run;
    now: number;
    selected: Selection;
    select: (to: Selection) => void;
    pointed?: Selection | null;
  } = $props();

  const items = $derived(stepItems(run, now));
  const AT_ONCE = 100;
  let limit = $state(AT_ONCE);
  const opened = $derived(selected.run === run.id ? selected.step : null);
  // As many as it takes to see the one that is open.
  const shown = $derived(
    items.slice(0, Math.max(limit, 1 + items.findIndex((i) => i.step?.function_id === opened))),
  );
  let openGroups = $state<Record<string, boolean>>({});

  function press(item: StepItem) {
    const [only, ...others] = item.children;
    if (others.length > 0) openGroups[item.key] = !openGroups[item.key];
    else if (only) select({ run: only.id, step: null });
    else if (item.step) {
      const { function_id } = item.step;
      select({ run: run.id, step: opened === function_id ? null : function_id });
    }
  }
  function took(child: Run): string {
    if (child.began === null) return "queued";
    return child.ended === null ? soFar(now - child.began) : duration(child.ended - child.began);
  }
  const point = (item: StepItem | null) =>
    (pointed = item?.step ? { run: run.id, step: item.step.function_id } : null);

  /** Brings a step picked in the timeline into view, without moving the page. */
  function reveal(node: HTMLElement) {
    const list = node.closest("aside");
    if (!list || list.scrollHeight <= list.clientHeight) return;
    const [box, frame] = [node.getBoundingClientRect(), list.getBoundingClientRect()];
    if (box.top < frame.top || box.bottom > frame.bottom) {
      list.scrollTo({ top: list.scrollTop + box.top - frame.top - 80 });
    }
  }
</script>

{#snippet line(name: string, code: boolean, failed: boolean, live: boolean, took: string)}
  <span class="min-w-0 flex-1 wrap-anywhere {code ? 'code text-xs/5' : ''}">{name}</span>
  {#if failed}<span class="text-fail">Failed</span>{/if}
  {#if live}<span class="self-center"><Glyph kind="run" size={10} /></span>{/if}
  <span class="min-w-14 text-right tabular-nums {live ? 'text-run font-medium' : ''}">{took}</span>
{/snippet}

<h3 class="mt-5 mb-1.5 text-[13px] font-semibold">Steps</h3>
{#if items.length === 0}
  <p class="text-ink-3 text-[13px]">
    {run.live ? "None recorded yet." : "None recorded."}
  </p>
{:else}
  <ol class="text-[13px]/5">
    {#each shown as item (item.key)}
      {@const open = item.step !== null && item.step.function_id === opened}
      {@const group = item.children.length > 1}
      <li class="border-line border-t">
        {#if item.step === null && item.children.length === 0}
          <span class="flex gap-2.5 py-1.5">
            {@render line(item.name, item.code, item.failed, item.live, item.took)}
          </span>
        {:else}
          <button
            type="button"
            aria-expanded={group ? !!openGroups[item.key] : item.step ? open : undefined}
            onclick={() => press(item)}
            onpointerenter={() => point(item)}
            onpointerleave={() => point(null)}
            class="hover:bg-sunk -mx-2 flex w-[calc(100%+16px)] gap-2.5 rounded-md px-2 py-1.5 text-left {open
              ? 'font-medium'
              : ''}"
          >
            {@render line(
              group ? `${item.name} × ${count(item.children.length)}` : item.name,
              item.code,
              item.failed,
              item.live,
              item.took,
            )}
          </button>
          {#if group && openGroups[item.key]}
            <ul class="pb-1.5 pl-3">
              {#each item.children as child (child.id)}
                <li>
                  <button
                    type="button"
                    title={child.id}
                    onclick={() => select({ run: child.id, step: null })}
                    class="hover:bg-sunk -mx-2 flex w-[calc(100%+16px)] gap-2.5 rounded-md px-2 py-1 text-left"
                  >
                    {@render line(
                      child.record.label === null ? child.id : `(${child.record.label})`,
                      true,
                      child.failed,
                      child.live,
                      took(child),
                    )}
                  </button>
                </li>
              {/each}
            </ul>
          {/if}
          {#if open && item.step}
            {@const { function_id, error_type, error_message, sleep_requested_ms, has_output } = item.step}
            <div class="pt-0.5 pb-3" use:reveal>
              {#if item.step.copied && run.record.forked_from}
                <p class="text-ink-2 mb-2">
                  This run was forked from
                  <a href={runHref(run.record.forked_from)} class="code quiet-link text-xs wrap-anywhere"
                    >{run.record.forked_from}</a
                  > and took this over from it.
                </p>
              {/if}
              {#if item.failed}
                <ErrorBox
                  type={error_type ?? "It failed"}
                  message={error_message}
                  url={stepResultUrl(run.id, function_id)}
                />
              {:else if sleep_requested_ms !== null}
                <p class="text-ink-2">It was asked to last {duration(sleep_requested_ms)}.</p>
              {:else if has_output}
                <Stored small title="Returned" url={stepResultUrl(run.id, function_id)} field="output" />
              {:else}
                <p class="text-ink-2">It returned nothing.</p>
              {/if}
            </div>
          {/if}
        {/if}
      </li>
    {/each}
  </ol>
  {#if shown.length < items.length}
    <button type="button" class="quiet-link mt-2 text-[13px]" onclick={() => (limit += AT_ONCE * 5)}>
      {count(items.length - shown.length)} more steps
    </button>
  {/if}
{/if}
