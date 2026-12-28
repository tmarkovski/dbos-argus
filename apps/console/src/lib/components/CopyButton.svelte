<script lang="ts">
  import Check from "@lucide/svelte/icons/check";
  import Copy from "@lucide/svelte/icons/copy";

  let {
    text,
    label,
    small = false,
  }: {
    text: string;
    /** `Copy the ID`, for whoever doesn't know the icon. */
    label: string;
    /** Within a line of text. */
    small?: boolean;
  } = $props();

  let copied = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function copy() {
    await navigator.clipboard.writeText(text);
    copied = true;
    clearTimeout(timer);
    timer = setTimeout(() => (copied = false), 1500);
  }
</script>

<button
  type="button"
  onclick={copy}
  aria-label={copied ? "Copied" : label}
  title={copied ? "Copied" : label}
  class="text-ink-3 hover:text-ink flex flex-none items-center justify-center {small
    ? '-my-1 size-6 rounded'
    : 'hover:bg-sunk size-7 rounded-md'}"
>
  {#if copied}<Check class={small ? "size-3" : "size-3.5"} />{:else}<Copy class={small ? "size-3" : "size-3.5"} />{/if}
</button>
