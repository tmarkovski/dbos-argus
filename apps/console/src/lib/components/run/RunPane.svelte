<script lang="ts">
  // Everything about one run of the family: what it did, what it got and what it gave.
  import type { RunDetail } from "$lib/api";
  import { delayBy, descend, ranFor, type Run } from "$lib/family";
  import { clockSeconds, daysAgo, duration, fullTime, inWords, soFar } from "$lib/format";
  import { runHref, type Selection } from "$lib/links";
  import { inputUrl, resultUrl } from "$lib/payloads.svelte";
  import { isRunning, known, statusGlyph, statusWord } from "$lib/runs";
  import Glyph from "../Glyph.svelte";
  import ErrorBox from "./ErrorBox.svelte";
  import Messages from "./Messages.svelte";
  import Published from "./Published.svelte";
  import StepList from "./StepList.svelte";
  import Stored from "./Stored.svelte";

  let {
    detail,
    root,
    run,
    now,
    selected,
    select,
    pointed = $bindable(null),
  }: {
    detail: RunDetail;
    /** The run the page is about. */
    root: Run;
    /** The one picked: that or one below it. */
    run: Run;
    now: number;
    selected: Selection;
    select: (to: Selection) => void;
    pointed?: Selection | null;
  } = $props();

  const record = $derived(run.record);
  const own = $derived(<T extends { workflow_id: string }>(all: T[]) =>
    all.filter((x) => x.workflow_id === run.id),
  );
  const events = $derived(own(detail.events));
  const streams = $derived(own(detail.streams));
  const messages = $derived(own(detail.messages));

  const word = $derived.by(() => {
    const doing = run.pieces.at(-1)?.kind;
    if (!isRunning(record.status)) return statusWord(record.status);
    if (doing === "sleep") return "Asleep";
    return doing === "message" || doing === "child" ? "Waiting" : statusWord(record.status);
  });

  const delay = $derived(run === root ? null : delayBy(run, root, now));

  const time = (ms: number) => (daysAgo(ms, now) === 0 ? clockSeconds(ms) : fullTime(ms));
  const span = (from: number, to: number | null) => {
    if (to === null) return `since ${time(from)}`;
    return `${time(from)} to ${daysAgo(from, to) === 0 ? clockSeconds(to) : fullTime(to)}`;
  };
  const ran = $derived(ranFor(run, now));
  // A run that took over steps had less to do than others.
  const usual = $derived(run.copied.length > 0 ? null : known(detail.usual[record.name ?? ""]));
  const queued = $derived((run.began ?? now) - run.created);
  const wasQueued = $derived(record.queue_name !== null || run.began === null);

  // --- beside its peers -------------------------------------------------------------

  const peers = $derived(
    descend(root)
      .filter((r) => r.name === run.name && r.began !== null)
      .map((r) => ({ run: r, ms: ranFor(r, now) ?? 0 })),
  );
  const slowest = $derived(Math.max(1, ...peers.map((p) => p.ms)) * 1.06);
  // More would only be a smear.
  const dots = $derived(peers.filter((p) => p.run !== run).slice(0, 300));
</script>

<div class="text-ink-2 flex items-center gap-2 text-[13px]">
  <Glyph kind={statusGlyph(record.status)} />{word}
</div>
<h2 class="code mt-2 text-base/[22px] font-semibold wrap-anywhere">{run.name}</h2>
<p class="code text-ink-3 mt-0.5 text-xs/[18px] wrap-anywhere">
  {#if run === root}{run.id}{:else}<a
      href={runHref(run.id)}
      title="Show this run on its own"
      class="quiet-link text-ink-2">{run.id}</a
    >{/if}
</p>

{#if run.failed}
  <div class="mt-4">
    {#key run.id}
      <ErrorBox
        type={record.status === "ERROR" ? (record.error_type ?? "It failed") : "It was started too many times"}
        message={record.error_message}
        url={record.has_error ? resultUrl(run.id) : null}
        state={record.updated_at}
      />
    {/key}
  </div>
{/if}
{#if delay}
  <p class="text-ink-2 mt-2.5 text-[13px]/[19px]">
    <span class="code text-xs">{delay.whom.name}</span>
    {#if delay.others}
      waited {duration(delay.ms)} longer because of this run.
    {:else if delay.queued * 5 > delay.ms}
      waited {duration(delay.ms)} for this run, {duration(delay.queued)} of it while this was queued.
    {:else}
      waited {duration(delay.ms)} for this run.
    {/if}
  </p>
{/if}

<dl class="mt-[18px] grid grid-cols-[auto_auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px]/5 tabular-nums">
  {#if wasQueued}
    <dt class="text-ink-3">Queued</dt>
    <dd class="font-medium whitespace-nowrap">{run.began === null ? soFar(queued) : duration(queued)}</dd>
    <dd class="text-ink-3">{run.began === null ? "since" : "from"} {time(run.created)}</dd>
  {/if}
  {#if ran !== null && run.began !== null}
    <dt class="text-ink-3">{run.live ? "Running" : "Ran"}</dt>
    <dd class="font-medium whitespace-nowrap">{run.live ? soFar(ran) : duration(ran)}</dd>
    <dd class="text-ink-3">{span(run.began, run.ended)}</dd>
  {/if}
  {#if usual}
    <dt class="text-ink-3">Usually</dt>
    <dd class="font-medium whitespace-nowrap">{duration(usual.p50_ms)}</dd>
    <dd class="text-ink-3">95% within {duration(usual.p95_ms)}</dd>
  {/if}
  {#if run !== root && (record.recovery_attempts ?? 0) > 1}
    <dt class="text-ink-3">Started</dt>
    <dd class="font-medium whitespace-nowrap">{inWords(record.recovery_attempts ?? 0)} times</dd>
    <dd></dd>
  {/if}
</dl>

{#key run.id}
  <StepList {run} {now} {selected} {select} bind:pointed />
{/key}

{#if peers.length > 2 && ran !== null}
  <h3 class="mt-5 text-[13px] font-semibold">
    The {inWords(peers.length)} <span class="code text-xs">{run.name}</span> here
  </h3>
  <div class="relative mx-1.5 h-[34px]" aria-hidden="true">
    <span class="border-line-2 absolute top-[17px] -inset-x-1.5 border-t"></span>
    {#each dots as peer (peer.run.id)}
      <span
        class="absolute top-[13px] -ml-[4.5px] size-[9px] rounded-full shadow-[0_0_0_1.5px_var(--panel)] {peer.run.failed
          ? 'bg-fail'
          : 'bg-bar-2'}"
        style:left="{(peer.ms / slowest) * 100}%"
      ></span>
    {/each}
    <span
      class="absolute top-[11px] -ml-[6.5px] size-[13px] rounded-full shadow-[0_0_0_2px_var(--panel)] {run.failed
        ? 'bg-fail'
        : run.live
          ? 'bg-run'
          : 'bg-ink'}"
      style:left="{(ran / slowest) * 100}%"
    ></span>
  </div>
  <div class="text-ink-3 flex justify-between text-xs/4 tabular-nums">
    <span>0 s</span><span class="text-ink">{duration(ran)} here</span><span>{duration(slowest)}</span>
  </div>
{/if}

{#key run.id}
  {#if events.length + streams.length > 0}<Published {events} {streams} />{/if}
{/key}
{#if messages.length > 0}<Messages {run} {messages} {now} />{/if}

{#if record.has_input}<Stored title="Input" url={inputUrl(run.id)} field="input" />{/if}
{#if record.has_output}
  <Stored title="Output" url={resultUrl(run.id)} field="output" state={record.updated_at} />
{/if}
