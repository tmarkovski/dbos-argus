<script lang="ts">
  import type { AppVersion } from "$lib/api";
  import { clock } from "$lib/clock.svelte";
  import { count, percent, plural, shortVersion } from "$lib/format";
  import { deployedSince } from "$lib/overview";

  let { versions }: { versions: AppVersion[] } = $props();
</script>

<ul>
  {#each versions as v (v.version + v.application_name)}
    {@const rate = v.started === 0 ? 0 : v.failed / v.started}
    <li class="border-line border-b py-[11px]">
      <span class="flex justify-between gap-3">
        <span class="min-w-0 truncate">
          <span class="code text-[13px] font-medium" title={v.version}>{shortVersion(v.version)}</span>
          {#if v.deployed_ms !== null}
            <span class="text-ink-3 text-[13px]">{deployedSince(v.deployed_ms, clock.now)}</span>
          {/if}
        </span>
        {#if v.started > 0}
          <span class="flex-none text-[13px] font-medium tabular-nums">
            {percent(v.failed, v.started)} failed
          </span>
        {/if}
      </span>
      <!-- Drawn thirteen times as long as it is, or a few percent would be a speck. -->
      <span
        class="bg-fail mt-[9px] mb-[7px] block h-[5px] rounded-r-[3px]"
        style:width="{Math.min(100, rate * 1300)}%"
      ></span>
      <span class="text-ink-3 block text-xs">
        {v.started === 0
          ? "No runs yet"
          : `${count(v.failed)} of ${plural(v.started, "run")}`}{v.active > 0
          ? `, ${count(v.active)} unfinished`
          : ""}
      </span>
    </li>
  {/each}
</ul>
