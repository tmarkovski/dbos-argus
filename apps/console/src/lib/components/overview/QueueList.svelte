<script lang="ts">
  import type { Live } from "$lib/api";
  import { clock } from "$lib/clock.svelte";
  import { queuesHref } from "$lib/links";
  import { queueRows } from "$lib/queues";
  import QueueSlots from "../QueueSlots.svelte";

  let { live }: { live: Live } = $props();

  const AT_MOST = 6;
  const rows = $derived(queueRows(live, clock.now).filter((q) => q.busy));
</script>

{#if rows.length === 0}
  <p class="text-ink-2 pt-4">Nothing is queued or running on a queue.</p>
{:else}
  <ul>
    {#each rows.slice(0, AT_MOST) as queue (queue.name)}
      <li class="border-line border-b">
        <a href={queuesHref({ queue: queue.name })} class="group block py-[11px] hover:no-underline">
          <span class="flex justify-between gap-3">
            <span class="code truncate text-[13px] font-medium group-hover:underline">
              {queue.name}
            </span>
            <span class="flex-none text-[13px] {queue.stuck ? 'font-semibold' : 'text-ink-2'}">
              {queue.state}
            </span>
          </span>
          <span class="mt-1 flex h-5 items-center justify-between gap-3">
            <span class="min-w-0 overflow-hidden">
              <QueueSlots
                used={queue.used}
                total={queue.total}
                waiting={queue.waiting}
                stuck={queue.stuck}
              />
            </span>
            <span class="text-ink-3 flex-none text-xs">{queue.note}</span>
          </span>
        </a>
      </li>
    {/each}
  </ul>
{/if}
