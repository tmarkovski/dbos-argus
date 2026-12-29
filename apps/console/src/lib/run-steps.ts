/** The steps of a run as a list: what it did, in order, without DBOS's bookkeeping. */
import type { RunStep } from "./api";
import { isChildWait, isPublish, isStart, pieceName, ranFor, type Run } from "./family";
import { duration, soFar } from "./format";

export type StepItem = {
  key: string;
  name: string;
  /** Whether the name comes from the code. */
  code: boolean;
  /** Runs of the same workflow started one after the other. */
  children: Run[];
  /** What there is to open. null for runs, and for what hasn't finished. */
  step: RunStep | null;
  failed: boolean;
  took: string;
  live: boolean;
  /** How long a sleep was meant to be, or a wait for a message that hasn't come. */
  limit: string | null;
};

export function stepItems(run: Run, now: number): StepItem[] {
  const items: StepItem[] = [];
  const childById = new Map(run.children.map((c) => [c.id, c]));
  const seen = new Set<Run>();
  const addChild = (child: Run) => {
    seen.add(child);
    const previous = items.at(-1);
    if (previous && previous.children[0]?.name === child.name) previous.children.push(child);
    else items.push({ ...empty(`run ${child.id}`), name: child.name, code: true, children: [child] });
  };

  for (const step of run.copied) {
    if (isPublish(step) || isChildWait(step) || step.function_name === "DBOS.sleep") continue;
    items.push({
      ...empty(`step ${step.function_id}`),
      name: step.function_name,
      code: true,
      step,
      failed: step.has_error,
      took: "Copied",
    });
  }
  for (const step of run.steps) {
    const child = isStart(step) ? childById.get(step.child_workflow_id ?? "") : undefined;
    if (child) {
      addChild(child);
      continue;
    }
    if (isPublish(step) || isChildWait(step)) continue;
    const piece = run.pieces.find((p) => p.step === step);
    // How long to wait for a message is noted as a sleep of its own.
    if (!piece && step.function_name === "DBOS.sleep") continue;
    const { text, code } = piece ? pieceName(piece) : { text: step.function_name, code: true };
    const [start, end] = [step.started_at, step.completed_at];
    // DBOS notes a sleep when it begins, with the time it is going to end.
    const live = piece?.end === null;
    const ms = live
      ? now - piece.start
      : piece?.end != null
        ? piece.end - piece.start
        : start && end
          ? Date.parse(end) - Date.parse(start)
          : null;
    const asked = step.sleep_requested_ms;
    items.push({
      ...empty(`step ${step.function_id}`),
      name: text,
      code,
      step,
      failed: step.has_error,
      took: ms === null ? "" : live ? soFar(ms) : duration(ms),
      live,
      limit:
        asked === null
          ? null
          : piece?.kind === "message"
            ? `It was going to wait for ${duration(asked)} at most.`
            : `It was asked to last ${duration(asked)}.`,
    });
  }
  // Started without a step of its own: from inside a step, or by a client.
  for (const child of run.children) if (!seen.has(child)) addChild(child);

  const last = run.pieces.at(-1);
  if (last?.kind === "running" && run.began !== null) {
    const took = soFar(now - last.start);
    items.push({ ...empty("running"), name: pieceName(last).text, took, live: true });
  }
  for (const item of items) {
    const [first, ...others] = item.children;
    if (!first) continue;
    item.failed = item.children.some((c) => c.failed);
    item.live = item.children.some((c) => c.live);
    const end = Math.max(...item.children.map((c) => c.ended ?? now));
    const ms = others.length === 0 ? ranFor(first, now) : end - first.created;
    item.took = ms === null ? "queued" : item.live ? soFar(ms) : duration(ms);
  }
  return items;
}

const empty = (key: string): StepItem => ({
  key,
  name: "",
  code: false,
  children: [],
  step: null,
  failed: false,
  took: "",
  live: false,
  limit: null,
});
