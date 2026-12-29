/**
 * Which versions of an application have workers.
 *
 * DBOS records every version that was registered, the last of them being the latest,
 * and on which one each run was started. It doesn't record who is running: a version
 * can be the latest without a single run, because every process registers its own.
 */
import type { VersionUse } from "./api";
import { MINUTE } from "./format";

const isOf = (app: string | null) => (v: VersionUse) =>
  app === null || (v.application_name ?? app) === app;

/** In the last day. */
export function lastStartOn(versions: VersionUse[], version: string, app: string | null): number | null {
  const starts = versions
    .filter((v) => v.version === version && isOf(app)(v))
    .map((v) => v.last_started_ms ?? 0);
  return Math.max(0, ...starts) || null;
}

/** The version a run was started on most recently, in the last day. */
export function inUse(versions: VersionUse[], app: string | null, except?: string): VersionUse | null {
  return versions
    .filter((v) => v.version !== except && v.last_started_ms !== null && isOf(app)(v))
    .reduce<VersionUse | null>(
      (newest, v) => ((v.last_started_ms ?? 0) > (newest?.last_started_ms ?? 0) ? v : newest),
      null,
    );
}

/** Whether it has been long enough since the last start on a version for its workers to
 * be gone. */
export const isGone = (lastStart: number | null, now: number) => now - (lastStart ?? 0) > 10 * MINUTE;

/** The version that took over from this one, if one did: later runs were started on it,
 * and none on this one for a while. */
export function replacedBy(versions: VersionUse[], version: string | null, now: number): VersionUse | null {
  const own = versions.filter((v) => v.version === version);
  if (version === null || own.some((v) => v.is_latest)) return null;
  const app = own[0]?.application_name ?? null;
  const latest = versions.find((v) => v.is_latest && isOf(app)(v));
  const last = lastStartOn(versions, version, app);
  return latest && (latest.last_started_ms ?? 0) > (last ?? 0) && isGone(last, now) ? latest : null;
}
