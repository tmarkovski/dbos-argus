/** The overview's four figures, and what to compare each with. */
import type { Live, Overview, Range, RunStats, VersionUse } from "./api";
import { atWhen, count, DAY, daysAgo, duration, inWords, list, shortVersion, when } from "./format";
import { inUse, isGone } from "./versions";
import type { Words } from "./words";

export const IN_RANGE: Record<Range, string> = {
  "1h": "the last hour",
  "24h": "the last 24 hours",
  "7d": "the last 7 days",
  "30d": "the last 30 days",
};

export type Figure = { label: string; value: string; note: string; trend: number[] };

function compare(now: number | null, before: number | null, write: (n: number) => string): string {
  if (now === null || before === null) return "No earlier data";
  if (write(now) === write(before)) return "Same as before";
  return `${now > before ? "Up" : "Down"} from ${write(before)}`;
}

/** Of the runs that are done. */
function successRate(s: RunStats): number | null {
  const done = s.succeeded + s.failed;
  return done === 0 ? null : (100 * s.succeeded) / done;
}

const asPercent = (n: number) => `${n === 100 ? "100" : n.toFixed(1)}%`;

/** Slices without a value repeat the one before. */
export function trend<T>(slices: T[], value: (s: T) => number | null): number[] {
  const values = slices.map(value);
  let last = values.find((v) => v !== null) ?? null;
  return last === null ? [] : values.map((v) => (last = v ?? last) ?? 0);
}

export function figures(overview: Overview): Figure[] {
  const { current, previous, slices, range } = overview;
  const days = (overview.until_ms - overview.since_ms) / 86_400_000;
  const earlier = previous.started > 0;
  const rate = successRate(current);
  const failed = current.failed === 0 ? "None failed" : `${count(current.failed)} failed`;
  return [
    {
      label: "Runs started",
      value: count(current.started),
      note: earlier
        ? compare(current.started, previous.started, count)
        : range === "7d" || range === "30d"
          ? `${count(Math.round(current.started / days))} a day`
          : "None in the time before",
      trend: trend(slices, (s) => s.started),
    },
    {
      label: "Succeeded",
      value: rate === null ? "—" : asPercent(rate),
      note: earlier ? compare(rate, successRate(previous), asPercent) : failed,
      trend: trend(slices, successRate),
    },
    {
      label: "Median duration",
      value: duration(current.duration_p50_ms),
      note:
        current.duration_p95_ms === null
          ? "Nothing has finished"
          : `p95 is ${duration(current.duration_p95_ms)}`,
      trend: trend(slices, (s) => s.duration_p50_ms),
    },
    {
      label: "Queue wait, p95",
      value: duration(current.wait_p95_ms),
      note:
        current.wait_p95_ms === null
          ? "Nothing was queued"
          : compare(current.wait_p95_ms, previous.wait_p95_ms, duration),
      trend: trend(slices, (s) => s.wait_p95_ms),
    },
  ];
}

/** `since 09:16 today`, `since Sun 11:36`. */
export function deployedSince(ms: number, now: number): string {
  return `since ${when(ms, now)}${daysAgo(ms, now) === 0 ? " today" : ""}`;
}

/** What is running: the application, its version, and since when. */
export function runningNow(live: Live | null, now: number): Words | null {
  const latest = live?.versions.filter((v) => v.is_latest) ?? [];
  if (!live || latest.length === 0) return null;
  const apps = list(latest.flatMap((v) => v.application_name ?? []));
  if (latest.length > 1) return [apps];
  const [last] = latest;
  const code = (v: VersionUse) => ({ code: shortVersion(v.version), title: v.version });
  const since = (v: VersionUse) => (v.deployed_ms === null ? "" : ` since ${when(v.deployed_ms, now)}`);
  const running = last.last_started_ms === null ? inUse(live.versions, last.application_name) : last;
  if (running === null) {
    // Nothing has started in the last day, so nobody may be there.
    return [apps ? `${apps}, version ` : "Version ", code(last), since(last)];
  }
  const text: Words = [apps ? `${apps}, running ` : "Running ", code(running), since(running)];
  const others = live.versions.filter((v) => v !== running && !isGone(v.last_started_ms, now));
  if (others.length > 0) {
    text.push(", and ", others.length === 1 ? code(others[0]) : `${inWords(others.length)} other versions`);
  }
  if (running === last || last.deployed_ms === null) return text;
  const never = now - last.deployed_ms < DAY ? "yet" : "in the last day";
  return [
    ...text,
    ". ",
    code(last),
    ` was deployed ${atWhen(last.deployed_ms, now)}, but no run has started on it ${never}`,
  ];
}
