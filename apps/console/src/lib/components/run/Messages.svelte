<script lang="ts">
  // What was sent to a run. DBOS doesn't record who sent it.
  import type { RunMessage } from "$lib/api";
  import type { Run } from "$lib/family";
  import { clockSeconds, daysAgo, duration, fullTime } from "$lib/format";
  import { inLine } from "$lib/values";
  import Glyph from "../Glyph.svelte";

  let { run, messages, now }: { run: Run; messages: RunMessage[]; now: number } = $props();

  const unread = $derived(messages.filter((m) => !m.consumed));
  const read = $derived(messages.filter((m) => m.consumed));
  const time = (m: RunMessage) => {
    const at = Date.parse(m.created_at);
    return daysAgo(at, now) === 0 ? clockSeconds(at) : fullTime(at);
  };

  /** Why the latest one wasn't read, as far as that can be told. */
  const why = $derived.by(() => {
    const latest = unread.at(-1);
    if (!latest) return null;
    const came = Date.parse(latest.created_at);
    if (run.ended !== null) {
      return came > run.ended
        ? `It came ${duration(came - run.ended)} after the run was over.`
        : "The run ended without reading it.";
    }
    const last = run.pieces.at(-1);
    if (last?.kind !== "message") return null;
    return came >= last.start
      ? `It came ${duration(came - last.start)} after the run began to wait. The run is probably listening on another topic.`
      : "It was there before the run began to wait. The run is probably listening on another topic.";
  });
</script>

{#snippet body(message: RunMessage)}
  <span class="min-w-0 flex-1">
    <span class="flex flex-wrap justify-between gap-x-3">
      <span class={message.topic === null ? "text-ink-2" : "code font-semibold wrap-anywhere"}>
        {message.topic ?? "No topic"}
      </span>
      <span class="text-ink-2 tabular-nums">{time(message)}, {message.consumed ? "read" : "not read"}</span>
    </span>
    <span class="code mt-0.5 block wrap-anywhere whitespace-pre-wrap">
      {inLine(message.value_decoded, 2000) ?? message.text ?? "It can’t be decoded"}
    </span>
  </span>
{/snippet}

<h3 class="mt-5 mb-1.5 text-[13px] font-semibold">Messages</h3>
<ul class="flex flex-col gap-1.5 text-xs/[18px]">
  {#each unread as message (message.message_id)}
    <li class="bg-warn-soft flex gap-2.5 rounded-lg px-3 py-2.5">
      <Glyph kind="mail" class="text-warn mt-[3px]" />
      {@render body(message)}
    </li>
  {/each}
  {#if why}<li class="text-ink-2 mt-0.5 mb-1 text-[13px]/[19px]">{why}</li>{/if}
  {#each read as message (message.message_id)}
    <li class="flex gap-2.5 px-3 py-1.5">
      <Glyph kind="mail" class="text-ink-3 mt-[3px]" />
      {@render body(message)}
    </li>
  {/each}
</ul>
