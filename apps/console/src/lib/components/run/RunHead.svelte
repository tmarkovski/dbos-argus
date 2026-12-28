<script lang="ts">
  // What a run is up to, as a headline, with the facts about it beside.
  import type { Snippet } from "svelte";
  import { ancestors, type Run } from "$lib/family";
  import { runHref, workflowHref } from "$lib/links";
  import type { Fact, Story } from "$lib/run-story";
  import Copy from "@lucide/svelte/icons/copy";
  import Check from "@lucide/svelte/icons/check";
  import Words from "../Words.svelte";

  let { run, story, facts, views }: { run: Run; story: Story; facts: Fact[]; views: Snippet } =
    $props();

  /** Attributes are up to the user, so there can be any number of them. */
  const AT_FIRST = 12;
  let all = $state(false);
  const shown = $derived(all || facts.length <= AT_FIRST + 1 ? facts : facts.slice(0, AT_FIRST));

  let copied = $state(false);
  async function copy() {
    await navigator.clipboard.writeText(run.id);
    copied = true;
    setTimeout(() => (copied = false), 1500);
  }
</script>

{#snippet slash()}<span aria-hidden="true">/</span>{/snippet}

<div class="flex flex-wrap items-start justify-between gap-x-16 gap-y-6">
  <div class="max-w-[640px] min-w-0 flex-[1_1_480px] max-sm:basis-full">
    <nav aria-label="Breadcrumb" class="text-ink-3 flex flex-wrap items-center gap-x-2 text-[13px]/5">
      <a href="#/runs/" class="text-ink-2">Runs</a>
      {#each ancestors(run) as above (above.id)}
        {@render slash()}
        <a href={runHref(above.id)} title={above.id} class="code text-ink-2 max-w-60 truncate text-xs">
          {above.name}{#if above.record.label !== null}({above.record.label}){/if}
        </a>
      {/each}
      {@render slash()}
      {#if run.record.name === null}
        <span>Unnamed workflow</span>
      {:else}
        <a
          href={workflowHref(run.record.name)}
          title="All runs of {run.record.name}"
          class="code text-ink-2 text-xs wrap-anywhere">{run.record.name}</a
        >
      {/if}
      {@render slash()}
      <span class="flex min-w-0 items-center gap-1">
        <span class="code text-ink text-xs wrap-anywhere">{run.id}</span>
        <button
          type="button"
          onclick={copy}
          aria-label={copied ? "Copied" : "Copy the ID"}
          class="text-ink-3 hover:text-ink -my-1 flex size-6 flex-none items-center justify-center rounded"
        >
          {#if copied}<Check class="size-3" />{:else}<Copy class="size-3" />{/if}
        </button>
      </span>
    </nav>
    <h1 class="mt-3 text-[30px]/9 font-semibold tracking-[-.025em] text-balance sm:text-[34px]/10">
      {story.title}
    </h1>
    <p class="text-ink-2 mt-2.5 text-base/[25px] text-pretty"><Words words={story.text} /></p>
  </div>

  <div class="min-w-0 flex-[0_1_580px] max-sm:basis-full">
    <div class="mb-[22px] flex sm:justify-end">{@render views()}</div>
    <dl class="grid grid-cols-[repeat(auto-fill,minmax(118px,1fr))] gap-x-5 gap-y-4">
      {#each shown as fact, i (i)}
        <div class="min-w-0">
          <dt class="text-ink-3 truncate text-xs" title={fact.label}>{fact.label}</dt>
          <dd
            title={fact.title}
            class="mt-0.5 font-medium wrap-anywhere tabular-nums {fact.code ? 'code text-[13px]/5' : ''}"
          >
            {#if fact.href}<a href={fact.href} class="quiet-link">{fact.value}</a>{:else}{fact.value}{/if}
          </dd>
        </div>
      {/each}
      {#if shown.length < facts.length}
        <div class="flex items-end">
          <button type="button" class="quiet-link" onclick={() => (all = true)}>
            {facts.length - shown.length} more
          </button>
        </div>
      {/if}
    </dl>
  </div>
</div>
