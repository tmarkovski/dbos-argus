<script lang="ts">
  // What a run wrote to a stream: the last values, as bars when they are numbers.
  import type { RunStream } from "$lib/api";
  import { clockSeconds, count, plural } from "$lib/format";
  import { fetchJson, streamUrl } from "$lib/payloads.svelte";
  import { inLine, numbersIn } from "$lib/values";
  import TrendBars from "../TrendBars.svelte";

  let { stream }: { stream: RunStream } = $props();

  type Values = {
    values: { offset: number; value: string; value_decoded: string | null; written_at: string | null }[];
  };
  const LIMIT = 60;

  // The previous values stay while newer ones are on their way.
  let values = $state.raw<Values["values"]>([]);
  let error = $state<string | null>(null);
  $effect(() => {
    // Again whenever there are more.
    void stream.entries;
    let current = true;
    fetchJson<Values>(streamUrl(stream.workflow_id, stream.key, LIMIT)).then(
      (answer) => {
        if (current) [values, error] = [answer.values, null];
      },
      (e: Error) => {
        if (current) error = e.message;
      },
    );
    return () => (current = false);
  });

  const numbers = $derived(numbersIn(values.map((v) => v.value_decoded), stream.key));
  const last = $derived(values.at(-1));
  const text = (v: Values["values"][number]) => inLine(v.value_decoded, 400) ?? v.value;
  let open = $state(false);
</script>

<li class="border-line border-t">
  <button
    type="button"
    aria-expanded={open}
    onclick={() => (open = !open)}
    class="hover:bg-sunk -mx-2 flex w-[calc(100%+16px)] items-end gap-3 rounded-md px-2 py-1.5 text-left"
  >
    <span class="code max-w-[45%] text-xs/5 wrap-anywhere">{stream.key}</span>
    {#if numbers}
      <span class="flex-none"><TrendBars values={numbers.slice(-24)} width={70} height={20} /></span>
    {:else if last}
      <span class="code text-ink-2 min-w-0 flex-1 truncate text-xs/5">{text(last)}</span>
    {/if}
    <span class="text-ink-3 ml-auto text-xs/5 whitespace-nowrap">
      {plural(stream.entries, "value")}{stream.closed ? "" : ", still open"}
    </span>
  </button>
  {#if open}
    <div class="pb-3 text-xs/[18px]">
      {#if error}<p class="text-ink-2">The values couldn’t be loaded. {error}</p>{/if}
      <ol class="bg-sunk max-h-72 overflow-auto rounded-lg px-3 py-2">
        {#each values as value (value.offset)}
          <li class="flex gap-3">
            <span class="text-ink-3 flex-none tabular-nums">
              {value.written_at === null ? value.offset : clockSeconds(Date.parse(value.written_at))}
            </span>
            <span class="code min-w-0 wrap-anywhere">{text(value)}</span>
          </li>
        {/each}
      </ol>
      {#if stream.entries > values.length && values.length > 0}
        <p class="text-ink-3 mt-1.5">The last {count(values.length)} of {count(stream.entries)}.</p>
      {/if}
    </div>
  {/if}
</li>
