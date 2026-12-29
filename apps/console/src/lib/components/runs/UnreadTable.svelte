<script lang="ts">
  import type { UnreadMessage } from "$lib/api";
  import { clock } from "$lib/clock.svelte";
  import { elapsed, shortId, when } from "$lib/format";
  import { runHref } from "$lib/links";
  import { whyUnread } from "$lib/run-list";
  import { statusGlyph, statusWord } from "$lib/runs";
  import Glyph from "../Glyph.svelte";

  let { messages }: { messages: UnreadMessage[] } = $props();

  const now = $derived(clock.now);
</script>

<table
  aria-label="Unread messages"
  class="w-full table-fixed border-separate border-spacing-0 tabular-nums [&_td]:truncate [&_td]:pr-6 [&_td:last-child]:pr-0 [&_th]:pr-6 [&_th]:text-left [&_th]:font-normal max-md:[&_th]:pr-0"
>
  <thead class="text-ink-3 text-xs [&_th]:h-[34px] [&_th]:font-medium">
    <tr class="*:border-line *:border-b *:whitespace-nowrap">
      <th scope="col" class="md:w-[32%]">Message</th>
      <th scope="col" class="w-[27%] max-md:hidden">Sent to</th>
      <th scope="col" class="w-[110px] max-lg:hidden">Arrived</th>
      <th scope="col" class="w-[124px] !text-right max-md:hidden">Unread for</th>
      <th scope="col" class="max-md:hidden">What happened</th>
    </tr>
  </thead>
  <tbody class="*:hover:bg-sunk/60 [&_td]:h-[54px] [&_td]:border-b [&_th]:h-[54px] [&_th]:border-b max-md:[&_th]:py-2.5">
    {#each messages as message (message.message_id)}
      {@const { run, topic, text, created_ms } = message}
      <tr>
        <th scope="row">
          <span class="flex gap-3">
            <span class="text-warn flex pt-1"><Glyph kind="mail" /></span>
            <span class="min-w-0">
              <span class="block truncate text-[13px] font-semibold {topic ? 'code' : ''}">
                {topic ?? "No topic"}
              </span>
              <span class="code text-ink-2 block truncate text-xs/4" title={text}>
                {text ?? "Can’t be decoded"}
              </span>
              <!-- A phone has room for one column, so the others go under the message. -->
              <span class="text-ink-3 mt-1 block text-xs/4 md:hidden">
                Sent {when(created_ms, now)} to
                <a href={runHref(run.workflow_id)} class="code quiet-link text-ink font-medium">
                  {run.name ?? shortId(run.workflow_id)}</a
                >. {whyUnread(message, now)}.
              </span>
            </span>
          </span>
        </th>
        <td class="max-md:hidden">
          <a href={runHref(run.workflow_id)} class="flex gap-3 hover:no-underline">
            <span class="flex pt-[3px]">
              <Glyph kind={statusGlyph(run.status)} />
              <span class="sr-only">{statusWord(run.status)}: </span>
            </span>
            <span class="min-w-0">
              <span class="code block truncate text-[13px]">
                <span class="font-medium">{run.name ?? "unnamed"}</span><span class="text-ink-2"
                  >({run.label ?? "…"})</span
                >
              </span>
              <span class="text-ink-3 block truncate text-xs/4">
                {shortId(run.workflow_id)}{run.rerun_id ? `, rerun as ${shortId(run.rerun_id)}` : ""}
              </span>
            </span>
          </a>
        </td>
        <td class="max-lg:hidden">{when(created_ms, now)}</td>
        <td class="text-right font-medium max-md:hidden">{elapsed(now - created_ms)}</td>
        <td class="text-ink-2 max-md:hidden">{whyUnread(message, now)}</td>
      </tr>
    {/each}
  </tbody>
</table>
