<script lang="ts">
  // Links, like the time range, for the same reasons.
  let {
    applications,
    picked,
    href,
  }: {
    applications: string[];
    /** null for all of them. */
    picked: string | null;
    href: (application: string | null) => string;
  } = $props();
</script>

<div
  role="group"
  aria-label="Application"
  class="bg-sunk flex w-fit max-w-full flex-wrap rounded-[10px] p-[3px] text-[13px]"
>
  {#each [null, ...applications] as application (application)}
    {@const on = application === picked}
    <a
      href={href(application)}
      aria-current={on ? "true" : undefined}
      title={application}
      data-sveltekit-noscroll
      class="flex h-9 max-w-64 items-center rounded-[7px] px-3.5 font-medium hover:no-underline {on
        ? 'bg-panel text-ink shadow-[0_0_0_1px_var(--line-2)]'
        : 'text-ink-2 hover:text-ink'}"
    >
      <span class="truncate">{application ?? "All applications"}</span>
    </a>
  {/each}
</div>
