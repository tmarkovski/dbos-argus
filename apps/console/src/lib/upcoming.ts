/** What will happen in the next hour: timeouts, waits that end, delayed runs and
 * schedules. */
import type { Activity, Live, LiveRun } from "./api";
import { HOUR, list, shortId } from "./format";
import { groupBy } from "./group-by";
import { queuesHref, runHref, runsHref } from "./links";
import { waitEnds } from "./runs";

export type Upcoming = {
  at: number;
  kind: "start" | "wait" | "timeout";
  title: string;
  note: string;
  href: string;
};

const MINUTE = 60_000;
const minuteOf = (ms: number) => Math.floor(ms / MINUTE);

export function upcoming(
  live: Live | null,
  activity: Activity | null,
  now: number,
  within = HOUR,
): Upcoming[] {
  const soon = (ms: number | null): ms is number => ms !== null && ms > now && ms <= now + within;
  const events: Upcoming[] = [];

  const ends = groupBy(live?.runs ?? [], (r) => {
    const at = waitEnds(r);
    const timeout = r.deadline_ms !== null && (at === null || r.deadline_ms <= at);
    const when = timeout ? r.deadline_ms : at;
    if (!soon(when)) return "";
    return JSON.stringify([minuteOf(when), timeout ? "timeout" : r.wait?.kind, r.name]);
  });
  ends.delete("");
  for (const [key, runs] of ends) {
    const kind = (JSON.parse(key) as [number, string, string | null])[1];
    events.push(ending(kind, runs));
  }

  for (const group of live?.waiting ?? []) {
    if (!group.delayed) continue;
    const name = group.name ?? "A run";
    const due = groupBy(
      group.runs.filter((r) => soon(r.delay_until_ms)),
      (r) => minuteOf(r.delay_until_ms ?? 0),
    );
    for (const runs of due.values()) {
      events.push({
        at: Math.min(...runs.map((r) => r.delay_until_ms ?? 0)),
        kind: "start",
        title: runs.length === 1 ? `${name} starts` : `${runs.length} ${name} runs start`,
        note: runs.length === 1 && runs[0].label ? runs[0].label : "after a delay",
        href:
          runs.length === 1
            ? runHref(runs[0].workflow_id)
            : runsHref({ name: group.name, show: "unfinished" }),
      });
    }
  }

  // Schedules that fire together, next time only: every ten minutes says it all.
  const next = groupBy(
    (activity?.schedules ?? []).filter((s) => soon(s.next_ms)),
    (s) => JSON.stringify([s.next_ms, s.words ?? s.cron]),
  );
  for (const schedules of next.values()) {
    const [first] = schedules;
    const words = first.words ?? first.cron;
    events.push({
      at: first.next_ms ?? now,
      kind: "start",
      title: list(schedules.map((s) => s.name)),
      note: /^[A-Z][a-z]/.test(words) ? words.charAt(0).toLowerCase() + words.slice(1) : words,
      href: queuesHref({ schedule: first.name }),
    });
  }
  return events.sort((a, b) => a.at - b.at);
}

function ending(kind: string, runs: LiveRun[]): Upcoming {
  const [first] = runs;
  const n = runs.length;
  const who = n === 1 ? (first.name ?? "A run") : `${n} ${first.name ?? "unnamed"} runs`;
  const ids = runs.slice(0, n === 3 ? 2 : 3).map((r) => shortId(r.workflow_id));
  const shared = {
    note: list(n > ids.length ? [...ids.slice(0, 2), `${n - 2} more`] : ids),
    href:
      n === 1 ? runHref(first.workflow_id) : runsHref({ name: first.name, show: "unfinished" }),
  };
  if (kind === "timeout") {
    return {
      ...shared,
      at: Math.min(...runs.map((r) => r.deadline_ms ?? Infinity)),
      kind: "timeout",
      title: `${who} ${n === 1 ? "times" : "time"} out`,
    };
  }
  const [stops, wakes] = n === 1 ? ["stops", "wakes"] : ["stop", "wake"];
  return {
    ...shared,
    at: Math.min(...runs.map((r) => waitEnds(r) ?? Infinity)),
    kind: "wait",
    title: kind === "sleep" ? `${who} ${wakes} up` : `${who} ${stops} waiting for a message`,
  };
}
