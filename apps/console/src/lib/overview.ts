/** The overview's four figures, and what to compare each with. */
import type { Live, Overview, Range, RunStats, VersionUse } from "./api";
import { count, daysAgo, duration, list, shortVersion, when } from "./format";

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
export function trend(slices: RunStats[], value: (s: RunStats) => number | null): number[] {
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
export function runningNow(
  live: Live | null,
  now: number,
): { apps: string; version: VersionUse | null; since: string } | null {
  const latest = live?.versions.filter((v) => v.is_latest) ?? [];
  if (latest.length === 0) return null;
  const apps = list(latest.flatMap((v) => v.application_name ?? []));
  const [only] = latest;
  if (latest.length > 1) return { apps, version: null, since: "" };
  return {
    apps,
    version: { ...only, version: shortVersion(only.version) },
    since: only.deployed_ms === null ? "" : `since ${when(only.deployed_ms, now)}`,
  };
}
