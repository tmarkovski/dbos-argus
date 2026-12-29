<script lang="ts" module>
  export type GlyphKind = "fail" | "warn" | "run" | "wait" | "ok" | "mail";
</script>

<script lang="ts">
  // State as a shape first and a color second, so it reads without the color.
  // Decorative: the text beside it has to say the same thing.
  let {
    kind,
    size = 14,
    class: className = "",
  }: { kind: GlyphKind; size?: number; class?: string } = $props();
</script>

{#if kind === "mail"}
  <svg
    width={size}
    height={(size * 12) / 14}
    viewBox="0 0 14 12"
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    class="flex-none {className}"
  >
    <rect x=".8" y="1.2" width="12.4" height="9.6" rx="1.8" />
    <path d="M1.5 2.6 7 6.9l5.5-4.3" />
  </svg>
{:else}
  <svg
    width={size}
    height={size}
    viewBox="0 0 14 14"
    fill="none"
    stroke-width="1.6"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    class="flex-none {className}"
  >
    {#if kind === "fail"}
      <circle cx="7" cy="7" r="7" fill="var(--fail)" />
      <path d="M4.7 4.7l4.6 4.6M9.3 4.7l-4.6 4.6" stroke="var(--on-state)" />
    {:else if kind === "warn"}
      <path d="M7 .9 13.6 12.7H.4Z" fill="var(--warn)" stroke="var(--warn)" stroke-width="1" />
      <path d="M7 5v3.6M7 10.7v.1" stroke="var(--on-state)" />
    {:else if kind === "run"}
      <circle cx="7" cy="7" r="5.4" stroke="var(--run)" stroke-width="2.6" />
    {:else if kind === "wait"}
      <circle cx="7" cy="7" r="5.6" stroke="var(--ink-3)" stroke-dasharray="2.6 2.3" />
    {:else}
      <circle cx="7" cy="7" r="7" fill="var(--sunk)" />
      <path d="M4.2 7.3 6.2 9.3 9.9 5" stroke="var(--ink-2)" stroke-width="1.5" />
    {/if}
  </svg>
{/if}
