/**
 * What to say about schedules. DBOS keeps no record of when one was paused or edited,
 * nor of a due time that passed, so a gap only says that nothing ran.
 */
import type { ScheduleActivity, Stretch } from "./api";
import { atWhen, capitalize, clock, count, daysAgo, when } from "./format";

/** Runs this close to a missed time show that the workers were up. */
const NEARBY_MS = 30 * 60_000;

const total = (stretches: Stretch[]) => stretches.reduce((n, [, , times]) => n + times, 0);
export const timesRan = (s: ScheduleActivity) => total(s.ran);
export const timesMissed = (s: ScheduleActivity) => total(s.missed);

/** Whether another schedule went on while nothing ran for this one. */
export function othersRan(
  s: ScheduleActivity,
  all: ScheduleActivity[],
  [from, to]: Stretch,
): boolean {
  const near = ([first, last]: Stretch) => first <= to + NEARBY_MS && last >= from - NEARBY_MS;
  return all.some((o) => o !== s && o.ran.some(near) && !o.missed.some(near));
}

/** `Nothing ran at 02:00, though other schedules did`. */
export function missedInWords(s: ScheduleActivity, all: ScheduleActivity[], now: number): string {
  const n = timesMissed(s);
  const last = s.missed.at(-1);
  if (!last) return "";
  const at = atWhen(last[1], now);
  const text = n === 1 ? `Nothing ran ${at}` : `Nothing ran ${count(n)} times, last ${at}`;
  return s.active && othersRan(s, all, last) ? `${text}, though other schedules did` : text;
}

// --- time zones -----------------------------------------------------------------

const CITY =
  /^(?:Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific)\/(?:.+\/)?([^/]+)$/;

/** `Berlin`, `UTC`, `US/Eastern`. A schedule without a time zone runs by UTC. */
export function zoneName(zone: string | null): string {
  const name = zone || "UTC";
  return CITY.exec(name)?.[1].replaceAll("_", " ") ?? name;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(zone: string | undefined): Intl.DateTimeFormat {
  const options = { weekday: "short", hour: "2-digit", minute: "2-digit", timeZone: zone } as const;
  try {
    return new Intl.DateTimeFormat("en-GB", options);
  } catch {
    // One this browser doesn't know. The server takes such a zone for UTC, as well.
    return new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" });
  }
}

/** Without a zone, by the clock of this computer. */
function dayAndClock(zone: string | undefined, ms: number): string {
  const key = zone ?? "";
  const formatter = formatters.get(key) ?? formatterFor(zone);
  formatters.set(key, formatter);
  return formatter.format(ms);
}

/** A time it was or will be due, to compare clocks by. */
const someDueTime = (s: ScheduleActivity, now: number) => s.next_ms ?? s.recent.at(-1)?.due_ms ?? now;

/** Whether the clock it goes by shows the same time as the one on this computer. */
export function sameClock(s: ScheduleActivity, now: number): boolean {
  const at = someDueTime(s, now);
  return dayAndClock(s.time_zone ?? "UTC", at) === dayAndClock(undefined, at);
}

const NAMES_A_TIME = /\d\d:\d\d/;

/** `Every 10 min`, `Every day at 02:00`, `Mondays at 09:00 in Berlin`. */
export function cadence(s: ScheduleActivity, now: number): string {
  const words = s.words ?? s.cron;
  const sameEverywhere = s.words !== null && !NAMES_A_TIME.test(s.words);
  if (sameEverywhere || sameClock(s, now)) return words;
  const zone = zoneName(s.time_zone);
  return CITY.test(s.time_zone ?? "") ? `${words} in ${zone}` : `${words} ${zone}`;
}

/** `Every 10 min, next at 14:40`, `Mondays at 09:00 in Berlin, paused`. */
export function cadenceAndNext(s: ScheduleActivity, now: number): string {
  const words = cadence(s, now);
  if (!s.active) return `${words}, paused`;
  if (s.next_ms === null || NAMES_A_TIME.test(words)) return words;
  return `${words}, next ${atWhen(s.next_ms, now)}`;
}

/** `Berlin, 03:00 here`. */
export function zoneInWords(s: ScheduleActivity, now: number): string {
  const name = zoneName(s.time_zone);
  if (sameClock(s, now) || (s.words !== null && !NAMES_A_TIME.test(s.words))) return name;
  return `${name}, ${clock(someDueTime(s, now))} here`;
}

/** `14:40, 14:50, 15:00`, or `Tomorrow at 02:00` when there is only one to tell. */
export function nextTimes(s: ScheduleActivity, now: number): string {
  if (!s.active) return "None while it’s paused";
  if (s.next_ms === null) return "None";
  const soon = s.upcoming.slice(0, 3);
  if (soon.length === 3 && soon.every(([, , n]) => n === 1)) {
    return soon.map(([at]) => when(at, now)).join(", ");
  }
  return daysAgo(s.next_ms, now) === 0 ? clock(s.next_ms) : capitalize(atWhen(s.next_ms, now));
}
