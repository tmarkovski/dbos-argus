/**
 * Geometry of the Now view: time runs away from the present in both directions on
 * a log scale, so that the last seconds and the last day fit on one line.
 */
import type { LiveRun, ScheduleActivity } from "./api";
import { DAY, HOUR, inWords, plural, whenInText } from "./format";

const MINUTE = 60_000;
/** How far ahead the view reaches. */
export const AHEAD_MS = 4.6 * HOUR;
const BACK_AT_LEAST_MS = 24.6 * HOUR;

const spread = (ms: number) => Math.log10(1 + Math.abs(ms) / 10_000);

export type NowScale = {
  /** Percent from the left edge. What is beyond an edge sits on it. */
  x: (ms: number) => number;
  /** Where the present is. */
  now: number;
  marks: { x: number; label: string }[];
};

export function nowScale(now: number, oldest: number): NowScale {
  const left = spread(Math.max(BACK_AT_LEAST_MS, (now - oldest) * 1.05));
  const total = left + spread(AHEAD_MS);
  const x = (ms: number) => {
    const at = left + Math.sign(ms - now) * spread(ms - now);
    return Math.min(100, Math.max(0, (100 * at) / total));
  };
  const back = (
    [
      [30 * DAY, "30 days"],
      [7 * DAY, "7 days"],
      [DAY, "1 day"],
      [5 * HOUR, "5 h"],
      [HOUR, "1 h"],
      [10 * MINUTE, "10 min"],
      [MINUTE, "1 min"],
    ] as const
  ).filter(([ms]) => spread(ms) < left);
  const ahead = [
    [MINUTE, "in 1 min"],
    [10 * MINUTE, "10 min"],
    [HOUR, "1 h"],
    [4 * HOUR, "4 h"],
  ] as const;
  return {
    x,
    now: x(now),
    marks: [
      ...back.map(([ms, label], i) => ({ x: x(now - ms), label: i === 0 ? `${label} ago` : label })),
      ...ahead.map(([ms, label]) => ({ x: x(now + ms), label })),
    ],
  };
}

/** What fits on the bar of a run that has been going for longer than usual. */
export function onTheBar(run: LiveRun): string {
  const wait =
    run.wait === null ? null : run.wait.kind === "sleep" ? "sleeping" : "waiting for a message";
  if (run.attempts > 2) {
    return `Started ${inWords(run.attempts)} times${wait ? `, ${wait}` : ""}`;
  }
  if (wait) return wait.charAt(0).toUpperCase() + wait.slice(1);
  if (run.active_children) return `Waiting for ${plural(run.active_children, "run")} it started`;
  if (run.last_step) return `Nothing has finished since ${run.last_step}`;
  return "No step has finished yet";
}

/** Pixels from the left for marks at `xs`, each at least `gap` from the one before. */
export function apart(xs: number[], gap: number): number[] {
  const out: number[] = [];
  for (const x of xs) out.push(out.length === 0 ? x : Math.max(x, out[out.length - 1] + gap));
  return out;
}

/** Times whose marks would touch become one mark. Those nearest to now stay. */
export function thinned(times: number[], scale: NowScale, now: number, gap = 0.42): number[] {
  const kept: number[] = [];
  for (const t of [...times].sort((a, b) => Math.abs(a - now) - Math.abs(b - now))) {
    if (kept.every((k) => Math.abs(scale.x(k) - scale.x(t)) > gap)) kept.push(t);
  }
  return kept.sort((a, b) => a - b);
}

/** `Nothing ran at 02:00, though other schedules did`. */
export function missedInWords(s: ScheduleActivity, others: ScheduleActivity[], now: number): string {
  const n = s.missed.length;
  const last = s.missed[n - 1];
  const at = whenInText(last, now);
  const text = n === 1 ? `Nothing ran at ${at}` : `Nothing ran ${n} times, last at ${at}`;
  const near = others.some(
    (o) => o !== s && o.runs.some((r) => Math.abs(r.due_ms - last) <= 30 * MINUTE),
  );
  return s.active && near ? `${text}, though other schedules did` : text;
}
