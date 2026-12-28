<script lang="ts">
  import type { Words } from "$lib/words";

  let { words }: { words: Words } = $props();
</script>

{#each words as word, i (i)}{#if typeof word === "string"}{word}{:else if word.href}<a
      href={word.href}
      title={word.title}
      class="code quiet-link text-ink text-[.875em] wrap-anywhere">{word.code}</a
    >{:else}<span class="code text-ink text-[.875em] wrap-anywhere" title={word.title}>{word.code}</span
    >{/if}{/each}
