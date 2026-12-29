<script lang="ts">
  import { clock as clockTime } from "$lib/format";
  import type { Upcoming } from "$lib/upcoming";

  let { events }: { events: Upcoming[] } = $props();

  const AT_MOST = 8;
  const shown = $derived(events.slice(0, AT_MOST));
</script>

{#if shown.length === 0}
  <p class="text-ink-2 pt-4">Nothing is due in the next hour.</p>
{:else}
  <ul class="-mx-3 mt-2">
    {#each shown as event, i (event.kind + event.at + event.title + event.href)}
      <li>
        <a href={event.href} class="hover:bg-sunk flex gap-3 rounded-lg px-3 hover:no-underline">
          <span
            class="w-[38px] pt-[9px] font-medium tabular-nums {event.kind === 'timeout'
              ? 'text-warn-ink'
              : ''}"
          >
            {clockTime(event.at)}
          </span>
          <span aria-hidden="true" class="relative w-3.5 flex-none">
            <span
              class="border-line-2 absolute left-[6.5px] border-l"
              style:top={i === 0 ? "12px" : "0"}
              style:bottom={i === shown.length - 1 ? "auto" : "0"}
              style:height={i === shown.length - 1 ? "12px" : undefined}
            ></span>
            <svg width="14" height="14" viewBox="0 0 14 14" class="absolute top-3 left-0">
              {#if event.kind === "timeout"}
                <circle cx="7" cy="7" r="5" fill="var(--warn)" />
              {:else}
                <circle
                  cx="7"
                  cy="7"
                  r="4"
                  fill="var(--canvas)"
                  stroke={event.kind === "wait" ? "var(--run)" : "var(--ink-3)"}
                  stroke-width={event.kind === "wait" ? 2 : 1.6}
                />
              {/if}
            </svg>
          </span>
          <span class="min-w-0 flex-1 py-[9px] wrap-anywhere">
            {event.title}
            <span class="text-ink-3 block truncate text-xs">{event.note}</span>
          </span>
        </a>
      </li>
    {/each}
  </ul>
{/if}
