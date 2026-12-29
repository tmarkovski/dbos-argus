<script lang="ts">
  // Where the time of a run went. On top the run in real time; below it every run it
  // started, on an axis with the quiet stretches folded away. Dark is the chain of steps
  // that made it take as long as it did.
  import type { RunDetail, RunMessage } from "$lib/api";
  import {
    descend,
    heldUp,
    isPublish,
    pieceName,
    ranFor,
    triesAtEnd,
    type Piece,
    type Run,
  } from "$lib/family";
  import { axisTicks, foldedAxis, offsetLabel, parts } from "$lib/folded-axis";
  import { clockSeconds, count, daysAgo, duration, fullTime, inWords, soFar } from "$lib/format";
  import {
    bars,
    codeWidth,
    fitsStepByStep,
    MORE_AT_ONCE,
    placed,
    stepPieces,
    timelineRows,
    type Bar,
    type Look,
    type Row,
  } from "$lib/timeline-rows";
  import type { Selection } from "$lib/links";
  import { inLine } from "$lib/values";
  import { statusWord } from "$lib/runs";
  import Glyph from "../Glyph.svelte";
  import PlotTooltip from "../PlotTooltip.svelte";
  import { isLine, LOOK_NAMES, LOOKS } from "./look";

  let {
    detail,
    root,
    path,
    now,
    selected,
    select,
    pointed = $bindable(null),
  }: {
    detail: RunDetail;
    root: Run;
    path: Piece[];
    now: number;
    selected: Selection;
    select: (to: Selection) => void;
    /** The step under the pointer, here or in the list beside the timeline. */
    pointed?: Selection | null;
  } = $props();

  const LABELS = 248;
  const AXIS = 30;

  let width = $state(0);
  const narrow = $derived(width < 640);
  const labels = $derived(narrow ? 0 : LABELS);

  const family = $derived(descend(root));
  const held = $derived(new Set(path.map((p) => p.run)));
  const received = $derived(detail.messages.filter((m) => m.workflow_id === root.id));
  const axis = $derived(foldedAxis(root, now, received.map((m) => Date.parse(m.created_at))));
  const hasFuture = $derived(axis.stretches.at(-1)?.kind === "ahead");

  // Null until somebody decides.
  let stepByStep = $state<boolean | null>(null);
  const steps = $derived(stepByStep ?? fitsStepByStep(family));
  const hasSteps = $derived(family.some((r) => stepPieces(r).length > 0));
  let opened = $state<Record<string, number>>({});
  const layout = $derived(
    timelineRows(root, {
      steps,
      events: detail.events,
      streams: detail.streams,
      messages: detail.messages,
      held,
      opened,
      narrow,
      now,
    }),
  );
  const { rows } = $derived(layout);

  // How long each took, behind its bar. What ends near the right edge needs room for it.
  type Note = { text: string; failed: boolean; end: number; width: number };
  const notes = $derived.by(() => {
    const out = new Map<Row, Note>();
    for (const row of rows) {
      if (row.kind === "step") {
        const { start, end, kind } = row.piece;
        const took = end === null ? soFar(now - start) : duration(end - start);
        out.set(row, noted(took, kind === "failed", end));
      } else if (row.kind === "run" && (row.run !== root || root.failed)) {
        // How long the first one took is in the headline.
        const text = row.run === root ? "" : tookInFull(row.run);
        out.set(row, noted(text, row.run.failed, row.run.ended));
      }
    }
    return out;
  });
  function noted(text: string, failed: boolean, end: number | null): Note {
    return { text, failed, end: axis.x(end ?? now), width: 14 + text.length * 6.6 + (failed ? 19 : 0) };
  }
  const margin = $derived.by(() => {
    if (narrow || hasFuture) return 0;
    const wide = Math.max(1, width - labels);
    // The more the plot gives up for them, the less they need: once is close enough.
    const over = [...notes.values()].map((n) => (n.end / 100) * wide + n.width - wide);
    const late = received.some((m) => isLate(m)) ? 62 : 0;
    return Math.ceil(Math.max(0, late, Math.min(170, ...[Math.max(0, ...over)])));
  });
  const plot = $derived(Math.max(0, width - labels - margin));

  const ticks = $derived(axisTicks(axis, plot));
  const strip = $derived(axis.folded ? parts(axis, path, root) : []);
  const x = (t: number) => axis.x(t);

  /** Sent when all of it was over. */
  function isLate(message: RunMessage): boolean {
    return !axis.live && Date.parse(message.created_at) > axis.until;
  }

  function look(piece: Piece): Look | null {
    switch (piece.kind) {
      case "queued":
        return "queued";
      case "work":
        if (piece.step && isPublish(piece.step)) return null;
        return heldUp(path, piece, now) ? "held" : "beside";
      case "sleep":
      case "message":
        return "wait";
      case "failed":
      case "running":
        return piece.kind;
      default:
        return "line";
    }
  }
  const barsOf = $derived.by(() => {
    const out = new Map<string, Bar[]>();
    for (const row of rows) {
      if (row.kind === "run") out.set(row.key, bars(row.run.pieces, look, x, now, plot));
      else if (row.kind === "step") out.set(row.key, bars([row.piece], look, x, now, plot));
    }
    return out;
  });
  const legend = $derived.by(() => {
    const used = new Set([...barsOf.values()].flatMap((all) => all.map((b) => b.look)));
    const order: Look[] = ["held", "beside", "failed", "running", "wait", "queued"];
    return order
      .filter((l) => used.has(l))
      .map((l) => ({ look: l, name: l === "held" && !used.has("beside") ? "Working" : LOOK_NAMES[l] }));
  });

  /** Where the bars of a row are centred. */
  function middle(row: Row): number {
    if (narrow) return row.height - 11;
    return row.kind === "run" && row.named ? 34 : row.height / 2;
  }
  const thickness = (row: Row) => (row.depth < 2 ? 16 : 14);

  // Lines down to a run that held the others up, and back from it.
  const hops = $derived.by(() => {
    // Where labels stand above the bars, the lines would only strike them out.
    if (narrow) return [];
    const middles = new Map(rows.flatMap((r) => (r.kind === "run" ? [[r.run, r.top + middle(r)]] : [])));
    const least = (axis.until - axis.created) / 2000;
    const steps = path.filter((p) => (p.end ?? now) - p.start > least);
    return steps.slice(1).flatMap((to, i) => {
      const from = steps[i];
      const [a, b] = [middles.get(from.run), middles.get(to.run)];
      if (from.run === to.run || a === undefined || b === undefined) return [];
      return [{ x: x(to.start), top: Math.min(a, b), height: Math.abs(b - a) }];
    });
  });

  /** Lines that cross a row, in pixels. */
  function linesAcross(row: Row | undefined): number[] {
    if (!row) return [];
    const y = row.top + middle(row);
    const crossing = hops.filter((h) => h.top < y && h.top + h.height > y).map((h) => (h.x / 100) * plot);
    return axis.live ? [...crossing, (x(now) / 100) * plot] : crossing;
  }
  /** Behind the bar, and clear of a line that passes there. */
  function noteLeft(row: Row, note: Note): number {
    const left = (note.end / 100) * plot + 8;
    const passing = linesAcross(row).find((px) => px > left - 5 && px < left + note.width - 6);
    return passing === undefined ? left : passing + 8;
  }

  // --- labels in the plot -----------------------------------------------------------

  const names = $derived.by(() => {
    const row = rows[0];
    if (row.kind !== "run" || !row.named) return [];
    const wanted = (barsOf.get(row.key) ?? [])
      .filter((b) => b.piece.step && !isLine(b.look) && b.look !== "wait")
      .sort((a, b) => b.to - b.from - (a.to - a.from))
      .slice(0, 60)
      .map((b) => {
        const text = b.piece.step?.function_name ?? "";
        const [from, to] = [(b.from / 100) * plot, (b.to / 100) * plot];
        const size = codeWidth(text);
        return { text, width: size, lefts: [from, to - size] };
      });
    return placed(wanted, plot + margin);
  });

  type Mark = { at: number; kind: "event" | "write"; label: string | null; title: string };
  const marks = $derived.by(() => {
    const out: Mark[] = [];
    for (const event of detail.events) {
      if (event.workflow_id !== root.id) continue;
      event.history.forEach((set, i) => {
        // Those of a fork can be from the run it was forked from.
        if (set.completed_at === null || Date.parse(set.completed_at) < root.created) return;
        const value = inLine(set.value_decoded, 60);
        const label = i === 0 ? event.key : inLine(set.value_decoded, 24);
        const at = x(Date.parse(set.completed_at));
        out.push({ at, kind: "event", label, title: value ? `${event.key}: ${value}` : event.key });
      });
    }
    for (const step of root.steps) {
      if (step.function_name !== "DBOS.writeStream" || step.started_at === null) continue;
      const at = x(Date.parse(step.started_at));
      out.push({ at, kind: "write", label: null, title: "A value written to a stream" });
    }
    return out.sort((a, b) => a.at - b.at);
  });
  const markLabels = $derived(
    placed(
      marks
        .filter((m) => m.label !== null)
        // Of several set at once, the last is what remained.
        .filter((m, i, all) => !all[i + 1] || ((all[i + 1].at - m.at) / 100) * plot > 6)
        .map((m) => {
          const text = m.label as string;
          const [px, size] = [(m.at / 100) * plot, codeWidth(text)];
          return { text, width: size, lefts: [px + 10, px - 10 - size] };
        }),
      plot + margin,
      14,
      linesAcross(rows.find((r) => r.kind === "published")),
    ),
  );
  const mail = $derived.by(() => {
    const all = received
      .filter((m) => !isLate(m))
      .map((m) => ({ ...m, px: (x(Date.parse(m.created_at)) / 100) * plot }));
    const wanted = [...all]
      .sort((a, b) => Number(a.consumed) - Number(b.consumed))
      .map((m) => {
        const text = m.consumed ? (m.topic ?? "") : m.topic === null ? "Not read" : ", not read";
        const size = codeWidth(m.topic ?? "") + (m.consumed ? 0 : text.length * 6.2);
        return { id: m.message_id, width: size, lefts: [m.px + 12, m.px - 12 - size] };
      });
    const lines = linesAcross(rows.find((r) => r.kind === "messages"));
    const left = new Map(placed(wanted, plot + margin, 14, lines).map((l) => [l.id, l.left]));
    return all.map((m) => ({ ...m, left: left.get(m.message_id) ?? null }));
  });

  const late = $derived(received.filter(isLate));

  function tookInFull(run: Run): string {
    const ran = ranFor(run, now);
    if (ran === null) return "queued";
    const tries = run.failed ? triesAtEnd(run) : 0;
    return (run.live ? soFar(ran) : duration(ran)) + (tries > 1 ? `, ${inWords(tries)} tries` : "");
  }

  // --- pointing ---------------------------------------------------------------------

  let pointer = $state<{ x: number; y: number } | null>(null);
  const under = $derived.by(() => {
    if (pointer === null || pointer.y < 0 || pointer.x < 0 || pointer.x > plot) return null;
    const { x: px, y } = pointer;
    const at = (px / Math.max(1, plot)) * 100;
    const row = rows.findLast((r) => r.top <= y && y < r.top + r.height) ?? null;
    return { at, time: axis.t(at), row, piece: row ? pieceAt(row, at) : null };
  });
  /** What is drawn at a place, give or take three pixels. The smallest when that is
   * several, for the others are easier to hit elsewhere. */
  function pieceAt(row: Row, at: number): Piece | null {
    const reach = (3 / Math.max(1, plot)) * 100;
    const all = row.kind === "run" ? row.run.pieces : row.kind === "step" ? [row.piece] : [];
    let [best, size] = [null as Piece | null, Infinity];
    for (const piece of all) {
      if (look(piece) === null) continue;
      const [from, to] = [x(piece.start), x(piece.end ?? now)];
      if (at < from - reach || at > to + reach || to - from >= size) continue;
      [best, size] = [piece, to - from];
    }
    return best;
  }
  function move(e: PointerEvent) {
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    pointer = { x: e.clientX - box.left - labels, y: e.clientY - box.top - AXIS };
    const step = under?.piece?.step;
    pointed = step ? { run: step.workflow_id, step: step.function_id } : null;
  }
  function leave() {
    pointer = null;
    pointed = null;
  }
  function pick(row: Row) {
    if (row.kind === "more") {
      opened[row.key] = (opened[row.key] ?? 0) + MORE_AT_ONCE;
    } else if (row.kind === "run" || row.kind === "step") {
      const piece = row.kind === "step" ? row.piece : under?.row === row ? under.piece : null;
      const step = piece?.step && !isPublish(piece.step) && piece.kind !== "child" ? piece.step : null;
      select({ run: row.run.id, step: step?.function_id ?? null });
    }
  }
  const sameStep = (a: Selection | null, piece: Piece) =>
    a !== null && a.step !== null && a.step === piece.step?.function_id && a.run === piece.run.id;

  const time = (t: number) => (daysAgo(t, now) === 0 ? clockSeconds(t) : fullTime(t));
  const sizeOf = (s: { from: number; to: number }) => ((s.to - s.from) / 100) * plot;
</script>

{#snippet rowLabel(row: Row)}
  {@const indent = narrow ? 0 : 8 + row.depth * 16}
  <span
    class="flex min-w-0 items-center gap-1.5 text-xs {narrow
      ? 'absolute top-1 left-0 z-1 h-4 max-w-full bg-(--row) pr-1'
      : row.kind === 'run' && row.named
        ? 'mt-[18px] h-8'
        : 'h-full'}"
    style:padding-left="{indent}px"
  >
    {#if row.kind === "run"}
      {@const strong = held.has(row.run)}
      <span class="code min-w-0 truncate {strong ? 'text-ink font-medium' : 'text-ink-2'}">
        {row.run.name}{#if row.run.record.label !== null}<span class="font-normal">({row.run.record.label})</span
          >{/if}
      </span>
    {:else if row.kind === "step"}
      {@const name = pieceName(row.piece)}
      <span class="text-ink-2 min-w-0 truncate {name.code ? 'code' : ''}">{name.text}</span>
    {:else if row.kind === "more"}
      <span class="text-ink-2 min-w-0 truncate">
        {count(row.runs.length)} more <span class="code">{row.name}</span>
      </span>
    {:else}
      <span class="text-ink-3">{row.kind === "published" ? "Events and streams" : "Messages"}</span>
    {/if}
  </span>
{/snippet}

{#snippet rowPlot(row: Row)}
  {@const y = middle(row)}
  {#if row.kind === "run" || row.kind === "step"}
    {@const h = thickness(row)}
    {#each barsOf.get(row.key) ?? [] as bar, i (i)}
      {@const name = bar.piece.step?.function_name ?? ""}
      {@const marked = sameStep(selected, bar.piece) || sameStep(pointed, bar.piece)}
      {@const fits =
        row.kind === "run" && !row.named && !isLine(bar.look) && bar.look !== "wait" && name !== "" &&
        sizeOf(bar) > codeWidth(name) + 14}
      <span
        class="absolute overflow-hidden {LOOKS[bar.look]} {marked ? 'ring-brand z-1 ring-2 ring-offset-1 ring-offset-[var(--canvas)]' : ''}"
        style:left="{bar.from}%"
        style:width="max(2px, calc({bar.to - bar.from}% - {isLine(bar.look) ? 2 : 1.5}px))"
        style:top="{isLine(bar.look) ? y - 1 : y - h / 2}px"
        style:height="{isLine(bar.look) ? 2 : h}px"
      >
        {#if fits}
          <span class="code block pl-[7px] text-[11.5px]" style:line-height="{h}px">{name}</span>
        {/if}
      </span>
    {/each}
    {#if row.kind === "run" && row.run.live && row.run.record.wait && row.run === root}
      {@const end = Math.min(row.run.record.wait.until_ms, Date.parse(row.run.record.deadline_at ?? "") || Infinity)}
      {#if end > now}
        <span
          class="hatch absolute rounded-r-[2.5px] opacity-45"
          style:left="{x(now)}%"
          style:width="{x(end) - x(now)}%"
          style:top="{y - h / 2}px"
          style:height="{h}px"
        ></span>
      {/if}
    {/if}
    {#if row.kind === "run" && row.named}
      {#each names as name (name.left)}
        <span
          class="code text-ink-2 absolute text-[11.5px]/4 whitespace-nowrap"
          style:left="{name.left}px"
          style:top="{narrow ? 22 : 6}px">{name.text}</span
        >
      {/each}
    {/if}
    {@const note = notes.get(row)}
    {#if note}
      <span
        class="absolute flex h-[18px] items-center gap-1.5 text-xs/[18px] whitespace-nowrap tabular-nums {note.failed
          ? 'text-ink font-medium'
          : 'text-ink-3'} {narrow ? 'top-1 right-0 z-1 bg-(--row) pl-2' : ''}"
        style:left={narrow ? undefined : `${noteLeft(row, note)}px`}
        style:top={narrow ? undefined : `${y - 9}px`}
      >
        {#if note.failed}<Glyph kind="fail" size={13} />{/if}
        {note.text}
      </span>
    {/if}
  {:else if row.kind === "more"}
    {@const from = Math.min(...row.runs.map((r) => r.created))}
    {@const to = Math.max(...row.runs.map((r) => r.ended ?? now))}
    <span
      class="bg-bar-3 absolute h-2 rounded-[2.5px]"
      style:left="{x(from)}%"
      style:width="max(2px, {x(to) - x(from)}%)"
      style:top="{y - 4}px"
    ></span>
  {:else if row.kind === "published"}
    {#each marks as mark, i (i)}
      {#if mark.kind === "event"}
        <span
          title={mark.title}
          class="border-ink-2 bg-canvas absolute -ml-1 size-2 rotate-45 border-[1.5px]"
          style:left="{mark.at}%"
          style:top="{y - 4}px"
        ></span>
      {:else}
        <span
          title={mark.title}
          class="bg-ink-2 absolute h-[11px] w-0.5"
          style:left="{mark.at}%"
          style:top="{y - 6}px"
        ></span>
      {/if}
    {/each}
    {#each markLabels as label (label.left)}
      <span
        class="code text-ink-2 bg-canvas absolute pr-1 text-[11.5px]/[18px] whitespace-nowrap"
        style:left="{label.left}px"
        style:top="{y - 9}px">{label.text}</span
      >
    {/each}
  {:else if row.kind === "messages"}
    {#each mail as message (message.message_id)}
      <span
        class="absolute -ml-[7px] flex {message.consumed ? 'text-ink-3' : 'text-warn'}"
        style:left="{message.px}px"
        style:top="{y - 6}px"
        title="{message.topic ?? 'A message'}, sent at {time(Date.parse(message.created_at))}, {message.consumed
          ? 'read'
          : 'not read'}"><Glyph kind="mail" /></span
      >
      {#if message.left !== null}
        <span
          class="bg-canvas text-ink absolute px-0.5 text-xs/[18px] whitespace-nowrap"
          style:left="{message.left}px"
          style:top="{y - 9}px"
          >{#if message.topic !== null}<span class="code text-[11.5px] font-medium">{message.topic}</span
            >{/if}{#if !message.consumed}{message.topic === null ? "Not read" : ", not read"}{/if}</span
        >
      {/if}
    {/each}
    {#if late.length > 0}
      <span
        class="text-ink absolute flex items-center gap-1.5 text-xs/[18px] whitespace-nowrap {narrow
          ? 'right-0'
          : ''}"
        style:left={narrow ? undefined : `${plot + 8}px`}
        style:top="{y - 9}px"
        title={late.map((m) => `${m.topic ?? "A message"}, sent at ${time(Date.parse(m.created_at))}`).join("\n")}
      >
        <Glyph kind="mail" class="text-warn" />{late.length} later
      </span>
    {/if}
  {/if}
{/snippet}

<section aria-labelledby="where" class="min-w-0">
  <div class="mb-[18px] flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
    <h2 id="where" class="text-[15px] font-semibold">
      Where {duration(axis.until - axis.created)} went
    </h2>
    <div class="text-ink-2 flex flex-wrap items-center gap-x-[18px] gap-y-1 text-[13px]">
      {#each legend as key (key.look)}
        <span class="flex items-center gap-[7px]">
          <span class="relative h-3 w-[18px]" aria-hidden="true">
            <span
              class="absolute inset-x-0 {LOOKS[key.look]} {isLine(key.look) ? 'top-[5px] h-0.5' : 'inset-y-0'}"
            ></span>
          </span>
          {key.name}
        </span>
      {/each}
      {#if hasSteps}
        <label class="hover:text-ink flex cursor-pointer items-center gap-[7px]">
          <input
            type="checkbox"
            checked={steps}
            onchange={(e) => (stepByStep = e.currentTarget.checked)}
            class="accent-ink size-3.5 cursor-pointer"
          />
          Step by step
        </label>
      {/if}
    </div>
  </div>

  <div class="lg:-ml-2" bind:clientWidth={width}>
    {#if width > 0}
      {#if strip.length > 0}
        <div class="grid" style:grid-template-columns="{labels}px {plot}px">
          <span class="text-ink-2 text-[13px]/7 {narrow ? 'w-40' : 'pl-2'}">Real time</span>
          <div class="relative h-7 {narrow ? 'mt-7' : ''}">
            {#each strip as part (part.start)}
              {@const [from, to] = [axis.real(part.start), axis.real(part.end)]}
              {@const size = sizeOf({ from, to })}
              <span
                title="{part.kind === 'busy' ? 'Busy for ' : ''}{part.label}"
                class="absolute top-0 flex h-7 items-center justify-center overflow-hidden rounded-[3px] {part.kind ===
                'busy'
                  ? 'bg-bar'
                  : part.kind === 'quiet'
                    ? 'hatch'
                    : 'border-ink-3 border-[1.5px] border-dashed'}"
                style:left="{from}%"
                style:width="max(2px, calc({to - from}% - 1.5px))"
              >
                {#if size > part.label.length * 6.4 + 18}
                  <span
                    class="rounded px-[7px] text-xs/[18px] whitespace-nowrap {part.kind === 'busy'
                      ? 'text-canvas'
                      : 'bg-panel text-ink'}">{part.label}</span
                  >
                {/if}
              </span>
            {/each}
          </div>
          <span class="text-ink-2 self-end text-[13px]/5 {narrow ? 'hidden' : 'pl-2'}">
            Quiet stretches folded
          </span>
          <svg
            viewBox="0 0 1000 48"
            preserveAspectRatio="none"
            class="block h-12 w-full {narrow ? 'col-start-2' : ''}"
            aria-hidden="true"
          >
            {#each axis.stretches.filter((s) => s.kind !== "ahead") as s (s.start)}
              {@const [a, b, c, d] = [axis.real(s.start), axis.real(s.end), s.from, s.to].map((v) => v * 10)}
              <path
                d="M{a} 0C{a} 28 {c} 20 {c} 48H{d}C{d} 20 {b} 28 {b} 0Z"
                fill={s.kind === "plain" ? "var(--fold)" : "none"}
                stroke="var(--line-2)"
                vector-effect="non-scaling-stroke"
              />
            {/each}
          </svg>
        </div>
      {/if}

      <!-- The rows are buttons. What the pointer adds is a finer look at the same. -->
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class="relative"
        style:height="{layout.height + AXIS}px"
        onpointermove={move}
        onpointerleave={leave}
      >
        <div class="bg-canvas sticky top-0 z-10 h-[30px] pt-1.5" style:margin-left="{labels}px" style:width="{plot}px">
          <div class="text-ink-3 relative h-[18px] text-xs/[18px] tabular-nums">
            {#each ticks as tick (tick.kind + tick.x)}
              <span
                class="absolute whitespace-nowrap {tick.kind === 'now' ? 'text-run font-semibold' : ''} {tick.align ===
                'middle'
                  ? '-translate-x-1/2'
                  : tick.align === 'end'
                    ? '-translate-x-full'
                    : ''}"
                style:left="{tick.x}%">{tick.label}</span
              >
            {/each}
          </div>
        </div>

        <div class="absolute inset-x-0" style:top="{AXIS}px" style:height="{layout.height}px">
          {#each layout.rules as top (top)}
            <span class="border-line absolute inset-x-0 border-t" style:top="{top}px"></span>
          {/each}
          <div class="pointer-events-none absolute inset-y-0" style:left="{labels}px" style:width="{plot}px">
            {#each ticks.filter((t) => t.line) as tick (tick.kind + tick.x)}
              <span
                class="absolute inset-y-0 border-l {tick.kind === 'clock' ? 'border-line-2' : 'border-line'}"
                style:left="{tick.x}%"
              ></span>
            {/each}
            {#each axis.stretches.filter((s) => s.kind === "folded") as s (s.start)}
              <span class="pleats absolute inset-y-0" style:left="{s.from}%" style:width="{s.to - s.from}%"></span>
            {/each}
          </div>

          {#each rows as row (row.key)}
            {#if row.kind === "published" || row.kind === "messages"}
              <div
                class="absolute inset-x-0 grid"
                style:top="{row.top}px"
                style:height="{row.height}px"
                style:grid-template-columns="{labels}px minmax(0, 1fr)"
                style:--row="var(--canvas)"
              >
                {@render rowLabel(row)}
                <span class="relative col-start-2" style:width="{plot}px">{@render rowPlot(row)}</span>
              </div>
            {:else}
              {@const on =
                row.kind === "run"
                  ? selected.run === row.run.id && (selected.step === null || !steps)
                  : row.kind === "step" &&
                    selected.run === row.run.id &&
                    selected.step !== null &&
                    selected.step === row.piece.step?.function_id}
              <button
                type="button"
                aria-pressed={row.kind === "more" ? undefined : on}
                title={row.kind === "run"
                  ? `${row.run.id}, ${statusWord(row.run.record.status).toLowerCase()}`
                  : undefined}
                onclick={() => pick(row)}
                class="absolute inset-x-0 grid rounded-md text-left {on ? 'bg-brand-soft' : 'hover:bg-sunk/70'}"
                style:top="{row.top}px"
                style:height="{row.height}px"
                style:grid-template-columns="{labels}px minmax(0, 1fr)"
                style:--row={on ? "var(--brand-soft)" : "var(--canvas)"}
              >
                {@render rowLabel(row)}
                <span class="relative col-start-2" style:width="{plot}px">{@render rowPlot(row)}</span>
              </button>
            {/if}
          {/each}

          <div class="pointer-events-none absolute inset-y-0" style:left="{labels}px" style:width="{plot}px">
            {#each hops as hop, i (i)}
              <span
                class="border-ink absolute border-l-[1.5px]"
                style:left="{hop.x}%"
                style:top="{hop.top}px"
                style:height="{hop.height}px"
              ></span>
            {/each}
            {#if axis.live}
              <span class="border-run absolute inset-y-0 -ml-px border-l-2" style:left="{x(now)}%"></span>
            {/if}
            {#if under}
              <span class="border-ink-3 absolute inset-y-0 border-l" style:left="{under.at}%"></span>
              <PlotTooltip x={(under.at / 100) * plot} y={pointer?.y ?? 0} within={plot}>
                {#if under.piece}
                  {@const { piece } = under}
                  {@const name = pieceName(piece)}
                  <span class="block text-[15px]/5 font-semibold tabular-nums">
                    {duration((piece.end ?? now) - piece.start)}
                  </span>
                  <span class="text-ink-2 block text-xs/[17px]">
                    <span class={name.code ? "code" : ""}>{name.text}</span>{piece.kind === "failed"
                      ? ", failed"
                      : ""}, from {time(piece.start)}
                  </span>
                {:else}
                  <span class="block text-[15px]/5 font-semibold tabular-nums">{time(under.time)}</span>
                  <span class="text-ink-2 block text-xs/[17px]">
                    {offsetLabel(under.time - axis.created)} after it was {root.record.queue_name === null
                      ? "started"
                      : "queued"}{axis.live && under.time > now ? ", still to come" : ""}
                  </span>
                {/if}
              </PlotTooltip>
            {/if}
          </div>
        </div>
      </div>
    {/if}
  </div>
</section>

<style>
  .pleats {
    background: repeating-linear-gradient(90deg, var(--sunk) 0 5px, transparent 5px 9px);
  }
</style>
