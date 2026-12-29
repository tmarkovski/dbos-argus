/** Numbers, durations and times the way every screen writes them. */

const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** `640 ms`, `1.4 s`, `48 s`, `2 min 5 s`, `14 min`, `5 h 24 min`, `3 days`. */
export function duration(ms: number | null | undefined): string {
  if (ms == null) return "—";
  const s = Math.max(0, ms) / SECOND;
  if (s < 0.9995) return `${Math.round(s * 1000)} ms`;
  if (s < 9.95) return `${s.toFixed(1)} s`;
  if (s < 90) return `${Math.round(s)} s`;
  if (s < 600 - 0.5) {
    const whole = Math.round(s);
    const [minutes, seconds] = [Math.floor(whole / 60), whole % 60];
    return seconds === 0 ? `${minutes} min` : `${minutes} min ${seconds} s`;
  }
  const inMinutes = Math.round(s / 60);
  if (inMinutes < 60) return `${inMinutes} min`;
  const [hours, minutes] = [Math.floor(inMinutes / 60), inMinutes % 60];
  if (hours < 10) return minutes === 0 ? `${hours} h` : `${hours} h ${minutes} min`;
  if (hours < 72) return `${hours} h`;
  return `${Math.round(hours / 24)} days`;
}

/** For a clock that is running: whole minutes that have passed, not ticking
 * seconds. */
export function elapsed(ms: number): string {
  if (ms >= 90 * SECOND && ms < HOUR) return `${Math.floor(ms / MINUTE)} min`;
  return ms >= HOUR ? duration(ms) : `${Math.max(0, Math.floor(ms / SECOND))} s`;
}

/** The same to the second, for where the seconds matter. */
export function soFar(ms: number): string {
  const unit = ms < 10 * MINUTE ? SECOND : MINUTE;
  return duration(ms < HOUR ? Math.floor(ms / unit) * unit : ms);
}

export function count(n: number): string {
  return n.toLocaleString("en-US");
}

/** `0.4%`, `12%`. */
export function percent(part: number, whole: number): string {
  if (whole === 0) return "—";
  const p = (100 * part) / whole;
  return p > 0 && p < 10 && !Number.isInteger(p) ? `${p.toFixed(1)}%` : `${Math.round(p)}%`;
}

/** `<1%`, `7%`, for a column of them. */
export function wholePercent(part: number, whole: number): string {
  if (whole === 0) return "—";
  const p = (100 * part) / whole;
  return p > 0 && p < 0.5 ? "<1%" : `${Math.round(p)}%`;
}

const NUMBERS = "No one two three four five six seven eight nine ten eleven twelve".split(" ");

/** `three`, `13`. */
export function inWords(n: number): string {
  return n > 0 && n < NUMBERS.length ? NUMBERS[n] : n === 0 ? "no" : count(n);
}

/** `Three`, for the start of a sentence. */
export function InWords(n: number): string {
  return capitalize(inWords(n));
}

export function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** `1 run`, `12 runs`. */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${count(n)} ${n === 1 ? one : many}`;
}

/** `a, b and c`. */
export function list(items: string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

// --- times, in the browser's time zone ------------------------------------------

const formats = {
  clock: { hour: "2-digit", minute: "2-digit" },
  clockSeconds: { hour: "2-digit", minute: "2-digit", second: "2-digit" },
  weekday: { weekday: "short" },
  day: { weekday: "short", day: "numeric", month: "short" },
  date: { day: "numeric", month: "short" },
  full: {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  },
} satisfies Record<string, Intl.DateTimeFormatOptions>;

const formatters = Object.fromEntries(
  Object.entries(formats).map(([k, options]) => [
    k,
    new Intl.DateTimeFormat("en-GB", { ...options, hourCycle: "h23" }),
  ]),
) as Record<keyof typeof formats, Intl.DateTimeFormat>;

/** `14:36` */
export const clock = (ms: number) => formatters.clock.format(ms);
/** `14:36:18` */
export const clockSeconds = (ms: number) => formatters.clockSeconds.format(ms);
/** `Mon, 28 Dec` */
export const day = (ms: number) => formatters.day.format(ms).replace(",", "");
/** `28 Dec` */
export const date = (ms: number) => formatters.date.format(ms);
/** `Mon 28 Dec, 14:36:18` */
export const fullTime = (ms: number) => formatters.full.format(ms).replace(",", "");

function dayStart(ms: number): number {
  return new Date(ms).setHours(0, 0, 0, 0);
}

/** Whole calendar days from `ms` to `now`: 0 today, 1 yesterday, -1 tomorrow. */
export function daysAgo(ms: number, now: number): number {
  return Math.round((dayStart(now) - dayStart(ms)) / DAY);
}

/** `14:36` today, `Sun 14:36` within a week, `12 Dec 14:36` beyond. */
export function when(ms: number, now: number): string {
  const days = Math.abs(daysAgo(ms, now));
  if (days === 0) return clock(ms);
  return `${days < 7 ? formatters.weekday.format(ms) : date(ms)} ${clock(ms)}`;
}

/** `14:36`, `yesterday 14:36`, `tomorrow 02:00`, `Mon 09:00`, for running text. */
export function whenInText(ms: number, now: number): string {
  const days = daysAgo(ms, now);
  if (days === 1) return `yesterday ${clock(ms)}`;
  if (days === -1) return `tomorrow ${clock(ms)}`;
  return when(ms, now);
}

/** `at 14:36`, `yesterday at 14:36`, `on Sun at 14:36`, `on 12 Dec at 14:36`. */
export function atWhen(ms: number, now: number): string {
  const days = daysAgo(ms, now);
  if (days === 0) return `at ${clock(ms)}`;
  if (days === 1) return `yesterday at ${clock(ms)}`;
  if (days === -1) return `tomorrow at ${clock(ms)}`;
  return `on ${Math.abs(days) < 7 ? formatters.weekday.format(ms) : date(ms)} at ${clock(ms)}`;
}

const UUID = /^([0-9a-f]{8})-[0-9a-f]{4}-([0-9a-f])[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{4}([0-9a-f]{8})((?:-\d+)*)$/i;

/** An ID short enough for a label. IDs somebody chose stay whole.
 *
 * Those of version 7 begin with the time, the same for all runs of about a minute, so
 * it's their end that tells them apart. A run started by another has the ID of that one
 * and a number. */
export function shortId(id: string): string {
  const [, start, version, end, child] = UUID.exec(id) ?? [];
  if (start === undefined) return id;
  return (version === "7" ? `…${end}` : start) + child;
}

/** Versions are digests of the code unless somebody names them. */
export function shortVersion(version: string): string {
  return /^[0-9a-f]{12,}$/i.test(version) ? version.slice(0, 8) : version;
}
