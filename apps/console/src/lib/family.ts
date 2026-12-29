/**
 * A run and everything it started, read for drawing: a tree instead of flat lists, times
 * as numbers, and what each run was doing at any moment.
 */
import type { FamilyRun, Phase, RunDetail, RunStep } from "./api";
import { shortId } from "./format";
import { isFailed, isUnfinished } from "./runs";

export type PieceKind =
  | "queued"
  | "work"
  | "failed"
  | "sleep"
  /** For a message, or an event of another run. */
  | "message"
  /** For a run it started. */
  | "child"
  /** Since its last recorded step. */
  | "running"
  /** Between two steps, or with its worker gone. */
  | "gap";

export type Piece = {
  run: Run;
  kind: PieceKind;
  start: number;
  /** null while it goes on. */
  end: number | null;
  step: RunStep | null;
  /** The run it waits for, when that is part of the family. */
  child: Run | null;
};

export type Run = {
  id: string;
  name: string;
  record: FamilyRun;
  parent: Run | null;
  /** In the order they were started. */
  children: Run[];
  steps: RunStep[];
  /** What it took over from the run it was forked from, and didn't run itself. */
  copied: RunStep[];
  created: number;
  /** When a worker first took it, null while it is queued. */
  began: number | null;
  ended: number | null;
  failed: boolean;
  live: boolean;
  /** Everything from start to end, without holes. Those of steps that ran at the same
   * time overlap. */
  pieces: Piece[];
};

const ms = (iso: string) => Date.parse(iso);

export const isStart = (step: RunStep) =>
  step.child_workflow_id !== null && !step.function_name.startsWith("DBOS.");

const PUBLISHES = ["DBOS.setEvent", "DBOS.writeStream", "DBOS.closeStream"];
export const isPublish = (step: RunStep) => PUBLISHES.includes(step.function_name);
const CHILD_WAITS = ["DBOS.getResult", "DBOS.waitFirst", "DBOS.asyncio_wait"];
export const isChildWait = (step: RunStep) => CHILD_WAITS.includes(step.function_name);

/** Shorter than this, a hole between steps is DBOS at work. */
const NOTICEABLE_MS = 50;

export function buildFamily(detail: RunDetail): Map<string, Run> {
  const runs = new Map<string, Run>();
  for (const record of detail.family) {
    const [first] = record.phases;
    const created = ms(record.created_at);
    // A run that wasn't queued may still have taken a moment to get to its first step.
    const began = first?.kind === "queued" ? first.end_ms : created;
    runs.set(record.workflow_id, {
      id: record.workflow_id,
      name: record.name ?? shortId(record.workflow_id),
      record,
      parent: null,
      children: [],
      steps: [],
      copied: [],
      created,
      began,
      ended: record.completed_at === null ? null : ms(record.completed_at),
      failed: isFailed(record.status),
      live: isUnfinished(record.status),
      pieces: [],
    });
  }
  for (const step of detail.steps) runs.get(step.workflow_id)?.[step.copied ? "copied" : "steps"].push(step);
  for (const run of runs.values()) {
    run.parent = runs.get(run.record.parent_workflow_id ?? "") ?? null;
    run.parent?.children.push(run);
  }
  for (const run of runs.values()) {
    // By the step that started each: two started at once can have equal times.
    const order = new Map(run.steps.filter(isStart).map((s) => [s.child_workflow_id, s.function_id]));
    const place = (child: Run) => order.get(child.id) ?? Infinity;
    run.children.sort((a, b) => place(a) - place(b) || a.created - b.created);
  }
  for (const run of runs.values()) run.pieces = piecesOf(run, runs);
  return runs;
}

function piecesOf(run: Run, runs: Map<string, Run>): Piece[] {
  const stepById = new Map(run.steps.map((s) => [s.function_id, s]));
  const pieces: Piece[] = [];
  for (const phase of run.record.phases) {
    const step = phase.function_id === null ? null : (stepById.get(phase.function_id) ?? null);
    if (step && isStart(step) && !step.has_error) continue;
    const previous = pieces.at(-1);
    if (step && previous?.step === step) {
      // Waiting for a run comes in two phases, before and after that run was picked up.
      previous.end = phase.end_ms;
      continue;
    }
    pieces.push({
      run,
      kind: kindOf(phase, step, run),
      start: phase.start_ms,
      end: phase.end_ms,
      step,
      child: step && isChildWait(step) ? (runs.get(step.child_workflow_id ?? "") ?? null) : null,
    });
  }
  // `getResult` is recorded once it returns, so a run that is waiting for another looks
  // as if it had been running since its last step.
  const last = pieces.at(-1);
  if (last?.kind === "running") {
    const pending = run.children.find((c) => c.live);
    if (pending) [last.kind, last.child] = ["child", pending];
  }
  return withoutHoles(run, pieces);
}

function kindOf(phase: Phase, step: RunStep | null, run: Run): PieceKind {
  if (step && isChildWait(step)) return "child";
  if (phase.kind !== "wait") return phase.kind;
  const parked = phase.end_ms === null ? run.record.wait : null;
  if (parked) return parked.kind;
  return step?.function_name === "DBOS.sleep" ? "sleep" : "message";
}

function withoutHoles(run: Run, pieces: Piece[]): Piece[] {
  const out: Piece[] = [];
  let reached = run.created;
  const hole = (start: number, end: number) =>
    out.push({ run, kind: "gap", start, end, step: null, child: null });
  for (const piece of pieces) {
    if (piece.start - reached > NOTICEABLE_MS) hole(reached, piece.start);
    out.push(piece);
    reached = Math.max(reached, piece.end ?? Infinity);
  }
  if (run.ended !== null && run.ended - reached > NOTICEABLE_MS) hole(reached, run.ended);
  return out;
}

/** The run itself, then everything it started, depth first. */
export function descend(run: Run): Run[] {
  const out: Run[] = [];
  const visit = (r: Run) => {
    out.push(r);
    r.children.forEach(visit);
  };
  visit(run);
  return out;
}

/** From the run nobody else started down to the parent of this one. */
export function ancestors(run: Run): Run[] {
  const out: Run[] = [];
  for (let r = run.parent; r; r = r.parent) out.unshift(r);
  return out;
}

/** How long it ran, up to now if it still does. null while queued. */
export function ranFor(run: Run, now: number): number | null {
  return run.began === null ? null : (run.ended ?? now) - run.began;
}

// --- what held it up --------------------------------------------------------------

/**
 * The chain of work and waits that made the run end when it did, in order of time.
 *
 * Read backwards: whatever finished last before a moment is what the run was waiting for
 * then. Where that is another run, the chain goes through it, back to when it was started.
 * Everything else ran alongside.
 */
export function criticalPath(root: Run, now: number): Piece[] {
  const out: Piece[] = [];
  const visiting = new Set<Run>();

  function walk(run: Run, from: number, to: number) {
    visiting.add(run);
    let t = to;
    const latestFirst = [...run.pieces].sort(
      (a, b) => (b.end ?? now) - (a.end ?? now) || b.start - a.start,
    );
    for (const piece of latestFirst) {
      if (t <= from) break;
      if (piece.start >= t) continue;
      const { child } = piece;
      const end = Math.min(piece.end ?? now, t);
      const childEnd = child ? Math.min(child.ended ?? now, end) : 0;
      if (child && !visiting.has(child) && childEnd > piece.start) {
        // What is left after the child ended is its parent noticing.
        if (end > childEnd) out.push({ ...piece, start: childEnd, end });
        const since = Math.max(from, Math.min(child.created, childEnd));
        walk(child, since, childEnd);
        t = since;
      } else {
        const start = Math.max(piece.start, from);
        if (end > start) out.push({ ...piece, start, end });
        t = start;
      }
    }
    visiting.delete(run);
  }

  walk(root, root.created, root.ended ?? now);
  return out.reverse();
}

/** Whether most of a piece lies on the path. */
export function heldUp(path: Piece[], piece: Piece, now: number): boolean {
  const end = piece.end ?? now;
  let shared = 0;
  for (const p of path) {
    if (p.run !== piece.run) continue;
    shared += Math.max(0, Math.min(p.end ?? now, end) - Math.max(p.start, piece.start));
  }
  return shared * 2 > end - piece.start;
}

export type Delay = {
  /** Who got on later because of it. */
  whom: Run;
  ms: number;
  /** The part of it spent in a queue, when it was the only one waited for. */
  queued: number;
  /** Whether others were waited for at the same time, which would have taken less long. */
  others: boolean;
};

/**
 * How much earlier `root` would have got on had this run taken no time: up to when the
 * next slowest run waited for alongside it was done.
 */
export function delayBy(run: Run, root: Run, now: number): Delay | null {
  let saved = Infinity;
  let others = false;
  let queued = 0;
  for (let child = run; child !== root; child = child.parent as Run) {
    if (child.parent === null) return null;
    const wait = waitedTogether(child.parent, child, now);
    if (wait === null) return null;
    saved = Math.min(saved, wait.end - Math.max(wait.start, ...wait.others));
    others ||= wait.others.some((end) => end > wait.start);
    if (child === run) {
      queued = Math.max(0, Math.min(run.began ?? now, wait.end) - Math.max(run.created, wait.start));
    }
  }
  return Number.isFinite(saved) && saved >= NOTICEABLE_MS
    ? { whom: root, ms: saved, queued: Math.min(queued, saved), others }
    : null;
}

/** The stretch in which `parent` did nothing but wait for runs, `child` among them, and
 * when the others were done. */
function waitedTogether(
  parent: Run,
  child: Run,
  now: number,
): { start: number; end: number; others: number[] } | null {
  let stretch: Piece[] = [];
  let found: Piece[] | null = null;
  const close = () => {
    if (stretch.some((p) => p.child === child)) found = stretch;
    stretch = [];
  };
  for (const piece of parent.pieces) {
    if (piece.kind === "child") stretch.push(piece);
    // An event set between two waits doesn't separate them.
    else if ((piece.end ?? now) - piece.start > NOTICEABLE_MS) close();
  }
  close();
  if (found === null) return null;
  const start = Math.min(...(found as Piece[]).map((p) => p.start));
  const end = child.ended ?? now;
  const others = (found as Piece[]).flatMap((p) =>
    p.child && p.child !== child ? [p.child.ended ?? now] : [],
  );
  return end > start ? { start, end, others } : null;
}

/** Runs that failed without another one failing under them, in the order they did. */
export function failedFirst(root: Run): Run[] {
  const origins = descend(root).filter((r) => r.failed && !r.children.some((c) => c.failed));
  return origins.sort((a, b) => (a.ended ?? Infinity) - (b.ended ?? Infinity));
}

/** What went wrong, in a line. */
export function whyFailed({ record }: Run): string {
  if (record.status !== "ERROR") return "It was started too many times";
  return record.error_message ?? record.error_type ?? "It failed";
}

/** How often the step a run failed at was tried, for those that call it again themselves. */
export function triesAtEnd(run: Run): number {
  const own = run.steps.filter((s) => !isPublish(s) && s.function_name !== "DBOS.sleep");
  let tries = 0;
  for (let i = own.length - 1; i >= 0; i--) {
    if (!own[i].has_error || own[i].function_name !== own.at(-1)?.function_name) break;
    tries++;
  }
  return tries;
}

/** What a piece is, for a label or a tooltip. `code` when it is a name. */
export function pieceName(piece: Piece): { text: string; code: boolean } {
  const { kind, step, child, end } = piece;
  const text = (t: string) => ({ text: t, code: false });
  switch (kind) {
    case "queued":
      return text("Queued");
    case "sleep":
      return text("Asleep");
    case "message": {
      const what = step?.function_name === "DBOS.getEvent" ? "an event" : "a message";
      return text(`${end === null ? "Waiting" : "Waited"} for ${what}`);
    }
    case "child":
      return text(`${end === null ? "Waiting" : "Waited"} for ${child?.name ?? "another run"}`);
    case "running":
      return text("Next step, not finished");
    case "gap":
      return text("Nothing recorded");
    default:
      return step ? { text: step.function_name, code: true } : text("Working");
  }
}
