<script lang="ts">
  let { class: className = "" }: { class?: string } = $props();
</script>

<svg
  width="8"
  height="12"
  viewBox="0 0 8 12"
  fill="none"
  stroke="var(--ink-3)"
  stroke-width="1.6"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
  class="flex-none {className}"
>
  <path d="M1.5 1.5 6 6l-4.5 4.5" />
</svg>
