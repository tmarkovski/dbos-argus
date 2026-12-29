/**
 * A run and what it started, as cards with arrows between them.
 *
 * A card lists what its run did. An arrow leaves the line that started a run and arrives
 * at that run's card. Runs of one workflow that were started together and started nothing
 * themselves share a card, for what tells them apart is one line each.
 *
 * Heights are worked out here rather than measured, so that the layout can go first.
 */
import type { RunDetail, RunEvent, RunMessage, RunStream, Segment } from "./api";
import { ranFor, triesAtEnd, whyFailed, type PieceKind, type Run } from "./family";
import { capitalize, inWords } from "./format";
import { stepItems, type StepItem } from "./run-steps";
import { inLine } from "./values";

export type Line =
  | { kind: "step"; key: string; item: StepItem }
  /** What was left out to keep the card short: steps, and runs that steps started. */
  | { kind: "more"; key: string; steps: number; runs: number };

export type GroupRow = { run: Run; note: string | null; height: number };

type Box = {
  id: string;
  width: number;
  height: number;
  /** Including what hangs below it. */
  full: number;
  /** Where arrows arrive, from the top. */
  arrival: number;
};
export type RunCard = Box & {
  kind: "run";
  run: Run;
  lines: Line[];
  lineHeight: number;
  error: string | null;
  /** Events and streams. */
  published: { key: string; text: string; stream: boolean }[];
  hidden: number;
  message: { latest: RunMessage; text: string; others: number } | null;
};
export type GroupCard = Box & {
  kind: "group";
  name: string;
  /** Those shown. */
  rows: GroupRow[];
  runs: Run[];
  /** What the longest bar stands for. */
  longest: number;
};
export type MoreCard = Box & { kind: "more"; name: string; runs: Run[] };
export type Card = RunCard | GroupCard | MoreCard;

export type Arrow = { id: string; from: string; leaves: number; to: string; failed: boolean };
export type Graph = { cards: Card[]; arrows: Arrow[] };

export const HEAD = 44;
export const STRIP = 12;
export const GROUP_HEAD = 34;
export const GROUP_ROW = 28;
export const NOTE_LINE = 17;
/** Between a card and the message nobody has read. */
export const MESSAGE_GAP = 38;
const WIDTH = { first: 304, run: 240, group: 292 };
const PUBLISHED_ROW = 22;

/** At 11.5 to 12 pixels. */
const CHARACTER = 7;
const linesOf = (text: string, width: number, most: number) =>
  Math.min(most, Math.max(1, Math.ceil((text.length * CHARACTER) / width)));

const MOST_LINES = 10;
/** Lines that matter more than others, for each of them can lead to further cards. */
const MOST_STARTS = 20;
const MOST_ROWS = 12;
const MOST_CARDS = 12;
/** How many more each press shows. */
export const MORE_AT_ONCE = 50;

export function graphOf(
  root: Run,
  detail: Pick<RunDetail, "events" | "streams" | "messages">,
  now: number,
  /** Additional rows and cards, by the ID of the card that stands for them. */
  opened: Record<string, number> = {},
): Graph {
  const cards: Card[] = [];
  const arrows: Arrow[] = [];

  function add(run: Run): Card {
    const card = runCard(run, root, detail, now, opened[run.id] ?? 0);
    cards.push(card);
    card.lines.forEach((line, i) => {
      if (line.kind !== "step" || line.item.children.length === 0) return;
      const leaves = HEAD + STRIP + (i + 0.5) * card.lineHeight;
      const { children } = line.item;
      const point = (to: Card, runs: Run[]) =>
        arrows.push({
          id: `${run.id} ${line.key} ${to.id}`,
          from: card.id,
          leaves,
          to: to.id,
          failed: runs.some((r) => r.failed),
        });

      const alone = children.filter((c) => c.children.length === 0);
      const together = alone.length > 1 ? alone : [];
      const apart = children.filter((c) => !together.includes(c));
      const id = `${run.id} ${line.key}`;
      const shown = pick(apart, MOST_CARDS + (opened[id] ?? 0), now);
      for (const child of shown) point(add(child), [child]);
      const rest = apart.filter((c) => !shown.includes(c));
      if (rest.length > 0) {
        const more: MoreCard = {
          kind: "more",
          id,
          name: rest[0].name,
          runs: rest,
          width: WIDTH.run,
          height: HEAD,
          full: HEAD,
          arrival: HEAD / 2,
        };
        cards.push(more);
        point(more, rest);
      }
      if (together.length > 0) {
        const group = groupCard(`${id} group`, together, now, opened[`${id} group`] ?? 0);
        cards.push(group);
        point(group, together);
      }
    });
    return card;
  }

  add(root);
  return { cards, arrows };
}

function runCard(
  run: Run,
  root: Run,
  detail: Pick<RunDetail, "events" | "streams" | "messages">,
  now: number,
  additional: number,
): RunCard {
  const own = <T extends { workflow_id: string }>(all: T[]) => all.filter((x) => x.workflow_id === run.id);
  const first = run === root;
  const width = first ? WIDTH.first : WIDTH.run;
  const inner = width - 28;
  const lines = shorten(stepItems(run, now), additional);
  const lineHeight = first ? 28 : 26;

  const error = run.failed ? whyFailed(run) : null;
  const streamed = own<RunStream>(detail.streams).map((s) => ({
    key: s.key,
    text: `stream, ${s.entries} ${s.entries === 1 ? "value" : "values"}`,
    stream: true,
  }));
  const all = [
    ...own<RunEvent>(detail.events).map((e) => ({
      key: e.key,
      text: inLine(e.value_decoded, 60) ?? "",
      stream: false,
    })),
    ...streamed,
  ];
  const published = all.slice(0, all.length > 5 ? 4 : 5);

  let height = HEAD + STRIP + Math.max(1, lines.length) * lineHeight;
  if (error) height += 12 + 18 * linesOf(error, inner, 2);
  if (published.length > 0) height += 17 + PUBLISHED_ROW * (published.length + (all.length > 5 ? 1 : 0));
  height += published.length > 0 ? 8 : 12;

  const unread = own(detail.messages).filter((m) => !m.consumed);
  const latest = unread.at(-1);
  const text = latest ? (inLine(latest.value_decoded, 200) ?? latest.text ?? "") : "";
  const messageHeight = latest ? 26 + 20 + 6 + 18 * linesOf(text, inner - 2, 2) : 0;
  return {
    kind: "run",
    id: run.id,
    run,
    lines,
    lineHeight,
    error,
    published,
    hidden: all.length - published.length,
    message: latest ? { latest, text, others: unread.length - 1 } : null,
    width,
    height,
    full: height + (latest ? MESSAGE_GAP + messageHeight : 0),
    arrival: HEAD / 2,
  };
}

function groupCard(id: string, runs: Run[], now: number, additional: number): GroupCard {
  const shown = pick(runs, MOST_ROWS + additional, now);
  const rows = shown.map((run): GroupRow => {
    if (!run.failed) return { run, note: null, height: GROUP_ROW };
    const tries = triesAtEnd(run);
    const note = (tries > 1 ? `${capitalize(inWords(tries))} tries. ` : "") + whyFailed(run);
    return { run, note, height: GROUP_ROW + 8 + NOTE_LINE * linesOf(note, WIDTH.group - 40, 2) };
  });
  const more = shown.length < runs.length ? GROUP_ROW : 0;
  const height = GROUP_HEAD + rows.reduce((sum, r) => sum + r.height, 0) + more + 8;
  return {
    kind: "group",
    id,
    name: runs[0].name,
    rows,
    runs,
    longest: Math.max(1, ...runs.map((r) => ranFor(r, now) ?? 0)),
    width: WIDTH.group,
    height,
    full: height,
    arrival: Math.round(height / 2),
  };
}

/** The runs to show when there are too many: those that failed, still run, started others,
 * or took longest. In the order they were started. */
function pick(runs: Run[], most: number, now: number): Run[] {
  if (runs.length <= most + 1) return runs;
  const interest = (r: Run) => (r.failed ? 4 : 0) + (r.live ? 2 : 0) + (r.children.length > 0 ? 1 : 0);
  const chosen = new Set(
    [...runs]
      .sort((a, b) => interest(b) - interest(a) || (ranFor(b, now) ?? 0) - (ranFor(a, now) ?? 0))
      .slice(0, most),
  );
  return runs.filter((r) => chosen.has(r));
}

/** Leaves out steps from the middle. Those that failed, are going on or started runs come
 * before the others, and only go when there are a great many of them. */
function shorten(items: StepItem[], additional: number): Line[] {
  const all = items.map((item): Line => ({ kind: "step", key: item.key, item }));
  if (items.length <= MOST_LINES + additional) return all;
  const rank = ({ failed, live, children }: StepItem) =>
    failed ? 0 : live ? 1 : children.length > 0 ? 2 : 3;
  // Where it began and where it got to say more than what lies between.
  const outsideIn = items.map((_, i) => (i % 2 === 0 ? i / 2 : items.length - 1 - (i - 1) / 2));
  const keep = new Set<number>();
  for (const i of outsideIn.sort((a, b) => rank(items[a]) - rank(items[b]))) {
    if (keep.size >= (rank(items[i]) < 3 ? MOST_STARTS : MOST_LINES - 1) + additional) break;
    keep.add(i);
  }
  const kept = (i: number) => keep.has(i) || i < 0 || i === items.length;
  const out: Line[] = [];
  items.forEach(({ children }, i) => {
    // To say that one is missing takes as much room as that one.
    if (kept(i) || (kept(i - 1) && kept(i + 1))) {
      out.push(all[i]);
      return;
    }
    let last = out.at(-1);
    if (last?.kind !== "more") out.push((last = { kind: "more", key: `more ${i}`, steps: 0, runs: 0 }));
    if (children.length > 0) last.runs += children.length;
    else last.steps++;
  });
  return out;
}

const SEGMENTS: Record<PieceKind, Segment[0] | null> = {
  queued: "q",
  work: "k",
  failed: "f",
  sleep: "h",
  message: "h",
  child: "h",
  running: "r",
  gap: null,
};

/** The run from start to end, in percent of its own time. */
export function stripOf(run: Run, now: number): Segment[] {
  const end = run.ended ?? now;
  const share = (ms: number) => (100 * ms) / Math.max(1, end - run.created);
  const out: Segment[] = [];
  for (const piece of run.pieces) {
    const kind = SEGMENTS[piece.kind];
    if (kind === null) continue;
    const [left, width] = [share(piece.start - run.created), share((piece.end ?? end) - piece.start)];
    const last = out.at(-1);
    // Several runs waited for in turn are one wait.
    if (last && last[0] === kind && left - last[1] - last[2] < 0.5) last[2] = left + width - last[1];
    else if (width > 0) out.push([kind, left, width]);
  }
  return out;
}
