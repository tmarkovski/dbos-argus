<script lang="ts">
  import type { Note } from "$lib/queue-story";
  import CopyButton from "../CopyButton.svelte";
  import Words from "../Words.svelte";

  let { note }: { note: Note } = $props();

  const LOOKS = { warn: "bg-warn-soft", fail: "bg-fail-soft", plain: "bg-sunk" };
</script>

<div class="mt-4 rounded-lg px-3.5 py-3 {LOOKS[note.tone]}">
  <p class="font-semibold">{note.title}</p>
  <p class="text-ink-2 mt-[3px] text-[13px]/[19px] text-pretty"><Words words={note.text} /></p>
</div>
{#if note.fix}
  <p class="text-ink-2 mt-3 text-[13px]/[19px] text-pretty">{note.fix.text}</p>
  <div class="bg-sunk mt-1.5 flex items-start gap-1 rounded-md py-2 pr-1 pl-2.5">
    <code class="code min-w-0 flex-1 text-[11.5px]/[17px] wrap-anywhere whitespace-pre-wrap">{note.fix.code}</code>
    <span class="-my-1"><CopyButton text={note.fix.code} label="Copy the code" /></span>
  </div>
{/if}
