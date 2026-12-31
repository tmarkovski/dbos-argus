<script lang="ts">
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import type { Live, RunList } from "$lib/api";
  import { clock } from "$lib/clock.svelte";
  import ApplicationControl from "$lib/components/ApplicationControl.svelte";
  import Glyph from "$lib/components/Glyph.svelte";
  import Loading from "$lib/components/Loading.svelte";
  import Page from "$lib/components/Page.svelte";
  import RangeControl from "$lib/components/RangeControl.svelte";
  import RunTable from "$lib/components/runs/RunTable.svelte";
  import UnreadTable from "$lib/components/runs/UnreadTable.svelte";
  import ShapeLegend from "$lib/components/ShapeLegend.svelte";
  import { capitalize, count, shortVersion, when } from "$lib/format";
  import { parseRange, runsHref, type RunFilters } from "$lib/links";
  import { IN_RANGE } from "$lib/overview";
  import { useChannel } from "$lib/realtime";
  import { loadSearches, saveSearches, withSearch } from "$lib/recent-searches";
  import { routeUrl } from "$lib/route-url";
  import { failedEntries, finishedEntries, unfinishedEntries, unreadMatches } from "$lib/run-list";

  type Show = NonNullable<RunFilters["show"]>;
  const SHOWS: Show[] = ["unfinished", "failed", "finished", "unread"];

  const search = $derived(routeUrl(page.url).searchParams);
  const filters = $derived({
    q: search.get("q")?.trim() ?? "",
    name: search.get("name"),
    queue: search.get("queue"),
    version: search.get("version"),
    app: search.get("app"),
    range: parseRange(search.get("range")),
    show: SHOWS.find((s) => s === search.get("show")) ?? null,
  });
  /** The same list with something changed. */
  const but = (change: RunFilters) => runsHref({ ...filters, ...change });

  const FIRST_PAGE = 60;
  const MOST = 500;
  let finishedLimit = $state(FIRST_PAGE);
  const question = $derived(JSON.stringify([filters.q, filters.name, filters.queue, filters.version, filters.app, filters.range]));
  $effect(() => {
    void question;
    finishedLimit = FIRST_PAGE;
  });

  const listChannel = useChannel<RunList>("runs", () => ({
    range: filters.range,
    q: filters.q || null,
    name: filters.name,
    queue_name: filters.queue,
    version: filters.version,
    application_name: filters.app,
    finished_limit: finishedLimit,
  }));
  const liveChannel = useChannel<Live>("live");
  const list = $derived(listChannel.data);

  // --- search ---------------------------------------------------------------------

  let query = $state("");
  let asked = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Follow the address, for the back button and for links that search, but not over
  // what is being typed.
  $effect(() => {
    if (filters.q !== asked) {
      asked = filters.q;
      query = filters.q;
    }
  });

  function ask(q: string) {
    clearTimeout(timer);
    asked = q.trim();
    void goto(but({ q: asked }), { replaceState: true, keepFocus: true, noScroll: true });
  }
  function typed() {
    clearTimeout(timer);
    timer = setTimeout(() => ask(query), 250);
  }

  let recent = $state(loadSearches());
  // What somebody stopped at and that found something was worth typing.
  $effect(() => {
    const { q } = filters;
    if (!q || listChannel.stale || total === 0) return;
    const later = setTimeout(() => {
      recent = withSearch(recent, q);
      saveSearches(recent);
    }, 2000);
    return () => clearTimeout(later);
  });

  // --- what is on screen ----------------------------------------------------------

  const unread = $derived(
    (list?.unread ?? []).filter(
      (m) =>
        unreadMatches(m, filters.q) &&
        (filters.name === null || m.run.name === filters.name) &&
        (filters.queue === null || m.run.queue_name === filters.queue) &&
        (filters.version === null || m.run.version === filters.version) &&
        (filters.app === null || m.run.application_name === filters.app),
    ),
  );
  const total = $derived(list ? list.unfinished.count + list.failed.count + list.finished.count : 0);
  const shows = (section: Show) => filters.show === section || (filters.show === null && section !== "unread");
  const nothing = $derived(
    list !== null &&
      (filters.show === null
        ? total === 0
        : filters.show === "unread"
          ? unread.length === 0
          : list[filters.show].count === 0),
  );

  // Offered as a choice only when there is one to make.
  const applications = $derived((list?.applications.length ?? 0) > 1 ? list!.applications : []);

  const narrowed = $derived(
    [
      { label: "Workflow", value: filters.name, title: filters.name, href: but({ name: null }) },
      { label: "Queue", value: filters.queue, title: filters.queue, href: but({ queue: null }) },
      {
        label: "Version",
        value: filters.version === null ? null : shortVersion(filters.version),
        title: filters.version,
        href: but({ version: null }),
      },
      {
        label: "Application",
        // The control above shows it, unless it has no such application.
        value: filters.app !== null && applications.includes(filters.app) ? null : filters.app,
        title: filters.app,
        href: but({ app: null }),
      },
    ].filter((f) => f.value !== null),
  );

  const nothingText = $derived.by(() => {
    const where = IN_RANGE[filters.range];
    if (filters.q) return `Nothing matches “${filters.q}” in ${where}.`;
    const what = {
      unfinished: "Nothing is running or queued",
      failed: `No run failed in ${where}`,
      finished: `No run finished in ${where}`,
      unread: `Every message sent in ${where} was read`,
    };
    const of = narrowed.length > 0 || filters.app !== null ? " that fits these filters" : "";
    return filters.show === null ? `No run${of} in ${where}.` : `${what[filters.show]}${of ? `, or none${of}` : ""}.`;
  });
</script>

{#snippet chip(show: Show | null, label: string, n: number)}
  {@const on = filters.show === show}
  <a
    href={but({ show })}
    aria-current={on ? "true" : undefined}
    data-sveltekit-noscroll
    class="flex h-9 items-center gap-[7px] rounded-full px-3.5 font-medium whitespace-nowrap hover:no-underline {on
      ? 'bg-ink text-canvas'
      : 'hover:bg-sunk shadow-[inset_0_0_0_1px_var(--line-2)]'}"
  >
    {#if show === "unread"}<Glyph kind="mail" />{/if}
    {label}
    <span class="font-normal tabular-nums opacity-75">{count(n)}</span>
  </a>
{/snippet}

{#snippet heading(title: string, n: number)}
  <h2 class="text-[17px]/6 font-semibold">
    {title} <span class="text-ink-3 ml-1 font-normal tabular-nums">{count(n)}</span>
  </h2>
{/snippet}

<Page title="Runs">
  <div class="flex flex-wrap items-end justify-between gap-x-10 gap-y-5">
    <div class="min-w-0">
      <h1 class="text-[34px]/10 font-semibold tracking-[-.025em]">Runs</h1>
      <p class="text-ink-2 mt-1.5">
        {capitalize(IN_RANGE[filters.range])}, plus anything older that hasn’t finished. Runs started by
        another run are inside it.
      </p>
    </div>
    <RangeControl range={filters.range} href={(range) => but({ range })} />
  </div>

  {#if applications.length > 0}
    <div class="mt-5">
      <ApplicationControl {applications} picked={filters.app} href={(app) => but({ app })} />
    </div>
  {/if}

  <form
    onsubmit={(e) => {
      e.preventDefault();
      ask(query);
    }}
  >
    <label
      class="bg-panel text-ink-3 focus-within:outline-brand mt-6 flex h-[52px] items-center gap-3 rounded-xl px-[18px] shadow-[0_0_0_1px_var(--line-2),var(--lift)] focus-within:outline-2 focus-within:outline-offset-2"
    >
      <svg
        width="18"
        height="18"
        viewBox="0 0 14 14"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linecap="round"
        aria-hidden="true"
        class="flex-none"
      >
        <circle cx="6" cy="6" r="4.6" />
        <path d="M9.6 9.6 13 13" />
      </svg>
      <span class="sr-only">Search runs</span>
      <input
        type="search"
        bind:value={query}
        oninput={typed}
        placeholder="Search by ID, input, user, message or error"
        class="text-ink placeholder:text-ink-3 h-full min-w-0 flex-1 bg-transparent text-base outline-none"
      />
    </label>
  </form>

  {#if !list}
    <div class="mt-9"><Loading error={listChannel.error} /></div>
  {:else}
    <div class="mt-3.5 flex flex-wrap items-center justify-between gap-x-8 gap-y-2 text-[13px]">
      <div role="group" aria-label="Show" class="flex flex-wrap items-center gap-2">
        {@render chip(null, "All", total)}
        {@render chip("unfinished", "Unfinished", list.unfinished.count)}
        {@render chip("failed", "Failed", list.failed.count)}
        {@render chip("finished", "Finished", list.finished.count)}
        <span aria-hidden="true" class="bg-line-2 mx-1 h-5 w-px"></span>
        {@render chip("unread", "Unread messages", unread.length)}
      </div>
      {#if recent.length > 0}
        <div class="text-ink-3 flex min-w-0 flex-wrap items-center gap-x-[18px]">
          Recent searches
          {#each recent as q (q)}
            <a
              href={but({ q: filters.q === q ? "" : q, show: null })}
              class="code quiet-link text-ink-2 max-w-52 truncate text-[12.5px]/9"
            >
              {q}
            </a>
          {/each}
        </div>
      {/if}
    </div>

    {#if narrowed.length > 0}
      <div class="text-ink-2 mt-3 flex flex-wrap items-center gap-2 text-[13px]">
        Only
        {#each narrowed as { label, value, title, href } (label)}
          <a
            {href}
            data-sveltekit-noscroll
            title="{label} {title}"
            aria-label="Stop filtering by {label.toLowerCase()} {title}"
            class="bg-sunk hover:text-ink flex h-8 max-w-full items-center gap-1.5 rounded-lg pr-2 pl-3 hover:no-underline"
          >
            {label.toLowerCase()}
            <span class="code text-ink min-w-0 truncate font-medium">{value}</span>
            <svg
              width="16"
              height="16"
              viewBox="0 0 16 16"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              aria-hidden="true"
              class="flex-none"
            >
              <path d="M5 5l6 6M11 5l-6 6" />
            </svg>
          </a>
        {/each}
      </div>
    {/if}

    <div class="transition-opacity {listChannel.stale ? 'opacity-50' : ''}" aria-busy={listChannel.stale}>
      {#if nothing}
        <div role="status" class="text-ink-2 my-16 text-center text-base">
          <p class="wrap-anywhere">{nothingText}</p>
          {#if filters.range !== "30d" && filters.show !== "unfinished"}
            <p class="mt-2 text-sm">
              <a href={but({ range: "30d" })} class="quiet-link">Look at the last 30 days</a>
            </p>
          {/if}
        </div>
      {/if}

      {#if shows("unfinished") && list.unfinished.count > 0}
        <section class="mt-9">
          <div class="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
            {@render heading("Unfinished", list.unfinished.count)}
            <div class="max-lg:hidden"><ShapeLegend /></div>
          </div>
          <RunTable
            label="Unfinished runs"
            columns={{ shape: "Shape so far", took: "So far", note: "What it’s doing" }}
            entries={unfinishedEntries(list.unfinished)}
            {list}
            live={liveChannel.data}
            openAll={filters.q !== ""}
          />
          {#if list.unfinished.shown < list.unfinished.count}
            <p class="text-ink-3 mt-3 text-[13px]">
              The {count(list.unfinished.shown)} that started first of {count(list.unfinished.count)}. A search finds
              the others.
            </p>
          {/if}
        </section>
      {/if}

      {#if shows("failed") && list.failed.count > 0}
        <section class="mt-9">
          <div class="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
            {@render heading("Failed", list.failed.count)}
            <span class="text-ink-3 text-[13px]">
              {list.failed.folds.length > 0 ? "Same workflow and same error, one line" : ""}
            </span>
          </div>
          <RunTable
            label="Failed runs"
            columns={{ shape: "Shape", took: "Took", note: "Error" }}
            entries={failedEntries(list.failed)}
            {list}
            live={liveChannel.data}
            openAll={filters.q !== ""}
          />
        </section>
      {/if}

      {#if shows("finished") && list.finished.count > 0}
        <section class="mt-9">
          <div class="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
            {@render heading("Finished", list.finished.count)}
            <span class="text-ink-3 text-[13px]">
              Latest first{list.finished.shown < list.finished.count
                ? `, ${count(list.finished.shown)} of ${count(list.finished.count)} shown`
                : ""}
            </span>
          </div>
          <RunTable
            label="Finished runs"
            columns={{ shape: "Shape", took: "Took", note: "Result" }}
            entries={finishedEntries(list.finished)}
            {list}
            live={liveChannel.data}
            openAll={filters.q !== ""}
          />
          {#if list.finished.shown < list.finished.count && !filters.q}
            {#if finishedLimit < MOST}
              <button
                type="button"
                disabled={listChannel.stale}
                onclick={() => (finishedLimit = Math.min(MOST, finishedLimit + 100))}
                class="hover:bg-sunk mt-4 h-9 rounded-lg px-3.5 font-medium shadow-[inset_0_0_0_1px_var(--line-2)]"
              >
                Show more
              </button>
            {:else}
              <p class="text-ink-3 mt-3 text-[13px]">A search finds the older ones.</p>
            {/if}
          {/if}
        </section>
      {/if}

      {#if shows("unread") && unread.length > 0}
        <section class="mt-9">
          <div class="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
            {@render heading("Unread messages", unread.length)}
            <span class="text-ink-3 text-[13px]">A run that has finished will never read them</span>
          </div>
          <UnreadTable messages={unread} />
        </section>
      {/if}

      {#if filters.q && list.searched_since_ms !== null}
        <p class="text-ink-3 mt-6 text-[13px]">
          There are too many runs to search all of them. This one went back to
          {when(list.searched_since_ms, clock.now)}.
        </p>
      {/if}
    </div>
  {/if}
</Page>
