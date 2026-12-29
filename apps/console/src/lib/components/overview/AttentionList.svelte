<script lang="ts">
  import type { Attention } from "$lib/attention";
  import Chevron from "../Chevron.svelte";
  import Glyph from "../Glyph.svelte";
  import TrendBars from "../TrendBars.svelte";

  let {
    items,
    picked,
    pick,
  }: {
    items: Attention[];
    /** The one whose runs the plot points out. */
    picked: string | null;
    pick: (item: Attention) => void;
  } = $props();

  const AT_FIRST = 7;
  let all = $state(false);
  // One more item isn't worth a button.
  const shown = $derived(all || items.length <= AT_FIRST + 1 ? items : items.slice(0, AT_FIRST));
</script>

{#snippet body(item: Attention, away: boolean)}
  <span class="flex pt-[3px]">
    <Glyph kind={item.kind} class={item.kind === "mail" ? "text-warn mt-px" : ""} />
  </span>
  <span class="min-w-0 flex-1">
    <span class="block font-semibold wrap-anywhere">{item.title}</span>
    <span class="text-ink-2 block text-[13px]/[19px] text-pretty wrap-anywhere">{item.detail}</span>
  </span>
  {#if item.trend}
    <span class="pt-0.5"><TrendBars values={item.trend} width={72} height={20} kind="failed" /></span>
  {:else if away}
    <Chevron class="mt-[5px]" />
  {/if}
{/snippet}

{#if items.length === 0}
  <p class="text-ink-2 pt-4">Nothing else.</p>
{:else}
  <ul class="-mx-3 mt-1.5 flex flex-col gap-0.5">
    {#each shown as item (item.id)}
      {@const on = picked === item.id}
      <li class="rounded-lg {on ? 'bg-sunk' : ''}">
        {#if item.workflow === null}
          <a href={item.action.href} class="hover:bg-sunk flex gap-3 rounded-lg p-3 hover:no-underline">
            {@render body(item, true)}
          </a>
        {:else}
          <button
            type="button"
            aria-pressed={on}
            onclick={() => pick(item)}
            class="hover:bg-sunk flex w-full gap-3 rounded-lg p-3 text-left"
          >
            {@render body(item, false)}
          </button>
          {#if on}
            <div class="px-[38px] pb-3 text-[13px]/[19px]">
              <p class="text-ink-2 text-pretty wrap-anywhere">{item.explanation}</p>
              <a href={item.action.href} class="quiet-link mt-1.5 inline-block font-medium">
                {item.action.label}
              </a>
            </div>
          {/if}
        {/if}
      </li>
    {/each}
  </ul>
  {#if shown.length < items.length}
    <button type="button" onclick={() => (all = true)} class="quiet-link text-ink-2 mt-2 leading-8">
      Show {items.length - shown.length} more
    </button>
  {/if}
{/if}
