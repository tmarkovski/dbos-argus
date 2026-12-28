<script lang="ts">
  // What a run let others know while it ran.
  import type { EventSet, RunEvent, RunStream } from "$lib/api";
  import { clockSeconds, plural } from "$lib/format";
  import { inLine } from "$lib/values";
  import Stream from "./Stream.svelte";
  import Value from "./Value.svelte";

  let { events, streams }: { events: RunEvent[]; streams: RunStream[] } = $props();

  let opened = $state<Record<string, boolean>>({});
  const text = (e: { value: string; value_decoded: string | null }, longest: number) =>
    inLine(e.value_decoded, longest) ?? e.value;
  const at = (set: EventSet) => (set.completed_at === null ? "" : clockSeconds(Date.parse(set.completed_at)));
</script>

<h3 class="mt-5 mb-1.5 text-[13px] font-semibold">
  {events.length === 0 ? "Streams" : streams.length === 0 ? "Events" : "Events and streams"}
</h3>
<ul>
  {#each events as event (event.key)}
    {@const open = !!opened[event.key]}
    <li class="border-line border-t">
      <button
        type="button"
        aria-expanded={open}
        onclick={() => (opened[event.key] = !open)}
        class="hover:bg-sunk -mx-2 flex w-[calc(100%+16px)] gap-3 rounded-md px-2 py-1.5 text-left text-xs/5"
      >
        <span class="code max-w-[45%] wrap-anywhere">{event.key}</span>
        <span class="code text-ink-2 min-w-0 flex-1 {open ? 'truncate' : 'line-clamp-3 wrap-anywhere'}"
          >{text(event, 160)}</span
        >
      </button>
      {#if open}
        <div class="pb-3">
          <Value
            small
            title={event.history.length > 1 ? `Latest of ${plural(event.history.length, "value")}` : "Value"}
            value={{ raw: event.value, decoded: event.value_decoded, serialization: event.serialization }}
          />
          {#if event.history.length > 1}
            <ol class="mt-2 max-h-56 overflow-auto text-xs/[18px]">
              {#each event.history.toReversed() as set (set.function_id)}
                <li class="flex gap-3">
                  <span class="text-ink-3 flex-none tabular-nums">{at(set)}</span>
                  <span class="code min-w-0 wrap-anywhere">{text(set, 400)}</span>
                </li>
              {/each}
            </ol>
          {/if}
        </div>
      {/if}
    </li>
  {/each}
  {#each streams as stream (stream.key)}<Stream {stream} />{/each}
</ul>
