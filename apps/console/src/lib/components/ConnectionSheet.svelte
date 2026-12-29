<script lang="ts">
  // What Argus is connected to, and what is wrong with it when something is.
  // Opened from the "Live" indicator and from the alert under the top bar.
  import {
    argusPinCommand,
    dbosCompatOutdated,
    formatDialectLabel,
    getConnectionIndicatorState,
  } from "$lib/connection-diagnostics";
  import { connectionState } from "$lib/connection-state.svelte";
  import * as Sheet from "$lib/components/ui/sheet/index.js";
  import Glyph from "./Glyph.svelte";

  const state = $derived(getConnectionIndicatorState(connectionState));
  const connected = $derived(state !== "disconnected");
  const health = $derived(connectionState.health);
  const diagnostics = $derived(connectionState.diagnostics);
  // Non-null only when the server graded this database's revision as too old for
  // the running Argus build; carries the version to pin and the DBOS version to
  // upgrade to instead.
  const outdated = $derived(dbosCompatOutdated(diagnostics));
  const pinCommand = $derived(argusPinCommand(outdated));
  const detail = $derived(
    connected
      ? (health?.database_url ?? "")
      : (connectionState.fetchError ?? health?.database_error ?? ""),
  );
  const description = $derived.by(() => {
    if (connectionState.serverLost) return "This page can’t reach the Argus server, and keeps trying.";
    if (!connected) return "Argus can’t reach the database.";
    const name = { postgres: "DBOS Postgres", sqlite: "DBOS SQLite" };
    return `Read-only connection to the ${health?.database_dialect ? name[health.database_dialect] : "DBOS"} database.`;
  });
  const problem = {
    missing_table: "Missing table",
    missing_column: "Missing column",
    wrong_type: "Wrong type",
  };
</script>

{#snippet label(text: string)}
  <span class="text-ink-3 text-xs font-medium">{text}</span>
{/snippet}

<Sheet.Root bind:open={connectionState.sheetOpen}>
  <Sheet.Content class="flex w-full flex-col gap-0 p-0 data-[side=right]:sm:max-w-3xl">
    <Sheet.Header class="border-line border-b px-6 py-5">
      <Sheet.Title class="flex items-center gap-2.5 text-[15px] font-semibold">
        <Glyph kind={state === "connected" ? "run" : state === "issues" ? "warn" : "fail"} />
        {state === "connected"
          ? "Connected"
          : state === "issues"
            ? "Connected, but the schema doesn’t match"
            : "Disconnected"}
      </Sheet.Title>
      <Sheet.Description class="text-ink-2">{description}</Sheet.Description>
    </Sheet.Header>
    <div class="flex flex-1 flex-col gap-7 overflow-auto px-6 py-5">
      {#if detail}
        <div class="flex flex-col gap-1">
          {@render label(connected ? "URL" : "Error")}
          <p class="code text-[13px] break-all">{detail}</p>
        </div>
      {/if}

      {#if connected}
        <dl class="grid grid-cols-2 gap-4">
          <div class="flex flex-col gap-1">
            <dt>{@render label("Database")}</dt>
            <dd class="text-[13px]">
              {formatDialectLabel(health?.database_dialect, health?.database_version)}
            </dd>
          </div>
          {#if health?.dbos_schema_revision}
            <div class="flex flex-col gap-1">
              <dt>{@render label("DBOS schema revision")}</dt>
              <dd class="text-[13px]">
                {health.dbos_schema_revision}
                {#if outdated}
                  <span class="text-warn-ink">, and Argus needs {outdated.required_revision}</span>
                {/if}
              </dd>
            </div>
          {/if}
        </dl>
      {/if}

      {#if outdated}
        <div class="bg-warn-soft flex flex-col gap-4 rounded-lg p-4">
          <div class="flex flex-col gap-1">
            <span class="text-warn-ink font-semibold">This DBOS is too old for this Argus</span>
            <p class="text-pretty">
              Upgrade DBOS to
              <span class="code">{outdated.recommended_dbos_version}</span>
              or newer and let your app run its migrations, or go back to an older Argus.
            </p>
          </div>
          {#if pinCommand}
            <div class="flex flex-col gap-1">
              {@render label("Last Argus release that supports this database")}
              <code class="code bg-panel rounded-md px-2.5 py-2 text-[13px] break-all">
                {pinCommand}
              </code>
            </div>
          {/if}
          {#if outdated.missing_columns.length > 0}
            <div class="flex flex-col gap-1">
              {@render label("Columns Argus needs that this database lacks")}
              <ul>
                {#each outdated.missing_columns as column (column)}
                  <li class="code text-[13px]">dbos.{column}</li>
                {/each}
              </ul>
            </div>
          {/if}
        </div>
      {/if}

      {#if connected}
        <div class="flex flex-col gap-3">
          <div>
            <h3 class="font-semibold">Schema check</h3>
            <p class="text-ink-2 text-[13px]">
              Looks for the DBOS tables and columns that Argus reads.
            </p>
          </div>
          {#if connectionState.diagnosticsLoading}
            <p class="text-ink-2">Checking…</p>
          {:else if connectionState.diagnosticsError}
            <p class="text-fail">{connectionState.diagnosticsError}</p>
          {:else if diagnostics?.ok}
            <p class="flex items-center gap-2">
              <Glyph kind="ok" /> Everything Argus reads is there.
            </p>
          {:else if diagnostics}
            <div class="overflow-x-auto">
              <table class="w-full min-w-[480px] text-left text-[13px]">
                <thead>
                  <tr class="text-ink-3 border-line border-b text-xs">
                    <th class="py-2 pr-4 font-medium">Problem</th>
                    <th class="py-2 pr-4 font-medium">Where</th>
                    <th class="py-2 pr-4 font-medium">Expected</th>
                    <th class="py-2 font-medium">Found</th>
                  </tr>
                </thead>
                <tbody>
                  {#each diagnostics.issues as issue, i (i)}
                    <tr class="border-line border-b align-top">
                      <td class="py-2 pr-4">{problem[issue.kind]}</td>
                      <td class="code py-2 pr-4">
                        dbos.{issue.table_name}{issue.column_name ? `.${issue.column_name}` : ""}
                      </td>
                      <td class="code py-2 pr-4">{issue.expected_type ?? "—"}</td>
                      <td class="code py-2">{issue.actual_type ?? "—"}</td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
            {#if !outdated}
              <!-- Only a guess, so not when the revision gave a definite answer. -->
              <p class="text-ink-2 text-[13px]">
                Most likely this database was set up by an older DBOS than Argus expects.
              </p>
            {/if}
          {/if}
        </div>
      {/if}
    </div>
  </Sheet.Content>
</Sheet.Root>
