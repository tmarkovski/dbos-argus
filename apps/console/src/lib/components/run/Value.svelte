<script lang="ts">
  // A value out of the user's code: readable, as stored, copied, or with the whole
  // window to itself.
  import Check from "@lucide/svelte/icons/check";
  import Copy from "@lucide/svelte/icons/copy";
  import Maximize2 from "@lucide/svelte/icons/maximize-2";
  import * as Dialog from "$lib/components/ui/dialog/index.js";
  import { usePayloads, type Payload } from "$lib/payloads.svelte";
  import JsonView from "../JsonView.svelte";

  let {
    title,
    value,
    small = false,
  }: {
    title: string;
    value: Payload;
    /** Inside a list, where the title is said already. */
    small?: boolean;
  } = $props();

  const payloads = usePayloads();
  const stored = $derived(payloads.asStored || value.decoded === null);
  const text = $derived(stored ? value.raw : (value.decoded ?? value.raw));
  // Without a name it is DBOS's default for Python.
  const pickled = $derived((value.serialization ?? "pickle").includes("pickle"));
  /** More is only shown in the big window. */
  const PREVIEW = 20_000;
  const cut = $derived(text.length > PREVIEW);

  let big = $state(false);
  let copied = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function copy() {
    await navigator.clipboard.writeText(text);
    copied = true;
    clearTimeout(timer);
    timer = setTimeout(() => (copied = false), 1500);
  }
  const icon = "text-ink-3 hover:text-ink hover:bg-sunk flex size-7 items-center justify-center rounded-md";
</script>

{#snippet tools(within: boolean)}
  <span class="flex items-center gap-0.5">
    {#if value.decoded !== null}
      <button
        type="button"
        aria-pressed={stored}
        title={value.serialization ? `Stored as ${value.serialization}` : undefined}
        onclick={() => (payloads.asStored = !payloads.asStored)}
        class="text-ink-3 hover:text-ink hover:bg-sunk h-7 rounded-md px-2 text-xs"
      >
        {stored ? "Show readable" : "Show as stored"}
      </button>
    {/if}
    <button type="button" class={icon} onclick={copy} aria-label={copied ? "Copied" : `Copy ${title.toLowerCase()}`}>
      {#if copied}<Check class="size-3.5" />{:else}<Copy class="size-3.5" />{/if}
    </button>
    {#if !within}
      <button type="button" class={icon} onclick={() => (big = true)} aria-label="Enlarge {title.toLowerCase()}">
        <Maximize2 class="size-3.5" />
      </button>
    {/if}
  </span>
{/snippet}

{#snippet undecodable()}
  {#if value.decoded === null}
    <p class="text-ink-3 mt-1.5 text-xs/[17px]">
      Shown as stored{value.serialization ? `, as ${value.serialization}` : ""}.
      {pickled ? "Argus doesn’t load classes of your own, so it can’t read this." : "Argus can’t read this."}
    </p>
  {/if}
{/snippet}

<div class="flex items-center justify-between gap-2 {small ? '' : 'mt-5 mb-1'}">
  {#if small}
    <span class="text-ink-3 text-xs">{title}</span>
  {:else}
    <h3 class="text-[13px] font-semibold">{title}</h3>
  {/if}
  {@render tools(false)}
</div>
<JsonView
  text={cut ? `${text.slice(0, PREVIEW)}…` : text}
  class="bg-sunk max-h-72 overflow-auto rounded-lg px-3 py-2.5 text-xs/[18px] break-words whitespace-pre-wrap"
/>
{@render undecodable()}

<Dialog.Root bind:open={big}>
  <Dialog.Content class="flex max-h-[88vh] flex-col gap-3 sm:max-w-[min(1100px,calc(100%-4rem))]">
    <Dialog.Header class="flex-row items-center gap-4 pr-10">
      <Dialog.Title class="text-[15px] font-semibold">{title}</Dialog.Title>
      <Dialog.Description class="sr-only">{title}, in full</Dialog.Description>
      <span class="ml-auto">{@render tools(true)}</span>
    </Dialog.Header>
    <JsonView
      {text}
      class="bg-sunk min-h-0 flex-1 overflow-auto rounded-lg px-4 py-3 text-[13px]/5 break-words whitespace-pre-wrap"
    />
    {@render undecodable()}
  </Dialog.Content>
</Dialog.Root>
