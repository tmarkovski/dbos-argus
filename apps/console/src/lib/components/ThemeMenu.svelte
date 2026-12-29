<script lang="ts">
  import Check from "@lucide/svelte/icons/check";
  import Monitor from "@lucide/svelte/icons/monitor";
  import Moon from "@lucide/svelte/icons/moon";
  import Sun from "@lucide/svelte/icons/sun";
  import { DropdownMenu } from "bits-ui";
  import { theme, type Theme } from "$lib/theme.svelte";

  const THEMES = [
    { value: "system", label: "System", Icon: Monitor },
    { value: "light", label: "Light", Icon: Sun },
    { value: "dark", label: "Dark", Icon: Moon },
  ] as const;
  const picked = $derived(THEMES.find((t) => t.value === theme.picked) ?? THEMES[0]);

  $effect(() => {
    document.documentElement.classList.toggle("dark", theme.dark);
  });
</script>

<svelte:window onstorage={theme.reload} />

<DropdownMenu.Root>
  <DropdownMenu.Trigger
    title="Theme"
    aria-label="Theme: {picked.label}"
    class="text-ink-2 hover:text-ink data-[state=open]:text-ink flex size-9 items-center justify-center rounded-lg"
  >
    {#if theme.dark}<Moon class="size-4" />{:else}<Sun class="size-4" />{/if}
  </DropdownMenu.Trigger>
  <DropdownMenu.Portal>
    <DropdownMenu.Content
      align="end"
      sideOffset={4}
      collisionPadding={8}
      preventScroll={false}
      class="bg-panel shadow-lift z-50 min-w-36 rounded-[9px] p-1 text-[13px] outline-none"
    >
      <DropdownMenu.RadioGroup bind:value={() => theme.picked, (next) => (theme.picked = next as Theme)}>
        {#each THEMES as { value, label, Icon } (value)}
          <DropdownMenu.RadioItem
            {value}
            class="text-ink-2 data-highlighted:bg-sunk data-highlighted:text-ink data-[state=checked]:text-ink flex h-9 cursor-default items-center gap-2.5 rounded-md px-2.5 font-medium outline-none"
          >
            {#snippet children({ checked })}
              <Icon class="size-4 flex-none" />
              <span class="flex-1">{label}</span>
              {#if checked}<Check class="size-3.5 flex-none" />{/if}
            {/snippet}
          </DropdownMenu.RadioItem>
        {/each}
      </DropdownMenu.RadioGroup>
    </DropdownMenu.Content>
  </DropdownMenu.Portal>
</DropdownMenu.Root>
