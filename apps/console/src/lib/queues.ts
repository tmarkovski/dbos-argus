/**
 * Why queued runs haven't started.
 *
 * DBOS records neither which workers listen to a queue nor why a run is still in
 * one, so this is read off what it does record: how many slots are taken, when a
 * run last started, and which version each run was queued for.
 */
import type { Live, QueueLimits, QueueState, WaitingGroup, WaitingRun } from "./api";
import { count, duration, inWords, shortVersion, when } from "./format";
import { groupBy } from "./group-by";
import { inUse, isGone, lastStartOn } from "./versions";

export type Slots = {
  used: number;
  /** Across all workers. null when there is no such limit, or none DBOS knows of. */
  total: number | null;
  /** What one worker takes at a time. */
  perWorker: number | null;
};

export type WaitReason =
  | WrongVersion
  /** Every slot is taken. */
  | { kind: "full" }
  /** The queue has a rate limit and started a run within its period. */
  | { kind: "rate"; max: number; periodSec: number }
  /** There is room, it has taken far longer than usual, and nothing starts. */
  | { kind: "idle"; lastStart: number | null }
  /** Nothing out of the ordinary. */
  | { kind: "soon" };

/** No worker for the version they need, going by what has been started. DBOS only hands a
 * run to a worker on the version it was queued for, and one that was queued without a
 * version to a worker on the latest. */
export type WrongVersion = {
  kind: "version";
  version: string;
  isLatest: boolean;
  /** They were queued without one. */
  unversioned: boolean;
  /** What runs are started on instead: on this queue, if others do run that version. */
  current: string;
  onQueue: boolean;
  lastStart: number | null;
};

/** Runs that wait for the same thing: a queue, a partition of it, and a version. */
export type Lane = {
  queue: string | null;
  partition: string | null;
  version: string | null;
  names: (string | null)[];
  count: number;
  oldest: number;
  /** The first of them, in the order DBOS takes them. */
  runs: WaitingRun[];
  slots: Slots | null;
  usualWait: number | null;
  reason: WaitReason;
  /** It won't start without somebody doing something. */
  stuck: boolean;
};

export function queueSlots(queue: QueueState): Slots {
  return {
    used: queue.running,
    total: queue.limits?.concurrency ?? null,
    perWorker: queue.limits?.worker_concurrency ?? null,
  };
}

/** What limits one partition. A queue-wide limit still applies on top. */
export function partitionSlots(queue: QueueState, key: string | null): Slots {
  const limits = queue.limits;
  if (key === null || (!limits?.partition_concurrency && !limits?.partition_worker_concurrency)) {
    return queueSlots(queue);
  }
  return {
    used: queue.partitions.find((p) => p.key === key)?.running ?? 0,
    total: limits.partition_concurrency,
    perWorker: limits.partition_worker_concurrency,
  };
}

/** With a limit per worker only, one full worker's worth counts as full: how many
 * workers there are isn't recorded. */
export function isFull(slots: Slots): boolean {
  const limit = slots.total ?? slots.perWorker;
  return limit !== null && slots.used >= limit;
}

/** How long a run may wait before it's worth a remark. */
export function patience(queue: QueueState | undefined): number {
  return Math.max(60_000, 5 * (queue?.usual_wait?.p95_ms ?? 0));
}

function reasonFor(
  groups: WaitingGroup[],
  queue: QueueState | undefined,
  slots: Slots | null,
  live: Pick<Live, "runs" | "versions">,
  now: number,
): WaitReason {
  const oldest = Math.min(...groups.map((g) => g.oldest_ms));
  const limit = patience(queue);
  const tooLong = now - oldest > limit;
  const full = slots !== null && isFull(slots) || (queue !== undefined && isFull(queueSlots(queue)));

  if (tooLong) {
    const found = wrongVersion(groups[0], oldest, limit, full, queue, live, now);
    if (found) return found;
  }
  if (full) return { kind: "full" };
  const lastStart = queue?.last_started_ms ?? null;
  const { rate_limit_max: max, rate_limit_period_sec: periodSec } = queue?.limits ?? {};
  if (max && periodSec && lastStart !== null && now - lastStart < periodSec * 1000) {
    return { kind: "rate", max, periodSec };
  }
  if (tooLong && (lastStart === null || now - lastStart > limit)) return { kind: "idle", lastStart };
  return { kind: "soon" };
}

function wrongVersion(
  { version, latest_version: latest, application_name: app }: WaitingGroup,
  oldest: number,
  limit: number,
  full: boolean,
  queue: QueueState | undefined,
  live: Pick<Live, "runs" | "versions">,
  now: number,
): WrongVersion | null {
  const needed = version ?? latest;
  if (needed === null) return null;
  const holders = live.runs.filter((r) => r.queue_name === queue?.name);
  if (full && holders.some((r) => r.version === needed)) return null;
  const isLatest = needed === latest;
  const base = { kind: "version", version: needed, isLatest, unversioned: version === null } as const;

  // Something may run it, but not on this queue, where newer runs were started on another.
  const lastStart = lastStartOn(live.versions, needed, app);
  const started = new Map(queue?.started_on);
  const [newer] = [...started].filter(
    ([v, at]) => v !== needed && at > oldest && lastStartOn(live.versions, v, app) !== null,
  );
  const here = started.get(needed) ?? null;
  if (!full && !isGone(lastStart, now) && newer && (here ?? 0) < oldest) {
    return { ...base, current: newer[0], onQueue: true, lastStart: here };
  }
  // Or nothing does. The latest version may only be waiting for its first run, so it is
  // to blame only if others were started on another one in the meantime.
  const other = inUse(live.versions, app, needed);
  const passed = (other?.last_started_ms ?? 0) > Math.max(oldest, lastStart ?? 0);
  if (now - (lastStart ?? 0) <= limit || (!passed && (isLatest || latest === null))) return null;
  return { ...base, current: other?.version ?? latest ?? needed, onQueue: false, lastStart };
}

const PRIORITY_THEN_AGE = (a: WaitingRun, b: WaitingRun) =>
  (a.priority ?? 0) - (b.priority ?? 0) || a.created_ms - b.created_ms;

/** Everything waiting for a worker, longest-waiting first. */
export function lanes(live: Live, now: number): Lane[] {
  const all = eachLane(live, now);
  // Partitions share their workers: when nobody takes one, nobody takes the next
  // one either, even if its runs haven't waited for long yet.
  for (const lane of all) {
    if (lane.reason.kind !== "soon") continue;
    const same = all.find((l) => l.queue === lane.queue && l.reason.kind === "idle");
    if (same) [lane.reason, lane.stuck] = [same.reason, true];
  }
  return all;
}

function eachLane(live: Live, now: number): Lane[] {
  const queues = new Map(live.queues.map((q) => [q.name, q]));
  const byLane = groupBy(
    live.waiting.filter((g) => !g.delayed),
    (g) =>
      JSON.stringify([g.queue_name, g.partition, g.version === g.latest_version ? "" : g.version]),
  );
  return [...byLane.values()]
    .map((groups) => {
      const [first] = groups;
      const queue = first.queue_name === null ? undefined : queues.get(first.queue_name);
      const slots = queue ? partitionSlots(queue, first.partition) : null;
      const reason = reasonFor(groups, queue, slots, live, now);
      return {
        queue: first.queue_name,
        partition: first.partition,
        version: first.version,
        names: [...new Set(groups.map((g) => g.name))],
        count: groups.reduce((n, g) => n + g.count, 0),
        oldest: Math.min(...groups.map((g) => g.oldest_ms)),
        runs: groups.flatMap((g) => g.runs).sort(PRIORITY_THEN_AGE),
        slots,
        usualWait: queue?.usual_wait?.p50_ms ?? null,
        reason,
        stuck: reason.kind === "version" || reason.kind === "idle",
      };
    })
    .sort((a, b) => a.oldest - b.oldest);
}

/** Where one run waits. */
export function laneOf(
  all: Lane[],
  run: { queue_name: string | null; queue_partition_key: string | null; application_version: string | null },
): Lane | null {
  const same = all.filter(
    (l) => l.queue === run.queue_name && l.partition === run.queue_partition_key,
  );
  return same.find((l) => l.version === run.application_version) ?? null;
}

/** Lanes of one queue that wait for the same reason, taken together. */
export type QueueWait = { lanes: Lane[]; count: number; oldest: number; reason: WaitReason; stuck: boolean };

/** The reason that needs a person first, then the longest-waiting. */
export function worstWait(all: Lane[], queue: string): QueueWait | null {
  const own = all.filter((l) => l.queue === queue);
  if (own.length === 0) return null;
  const worst = own.find((l) => l.stuck) ?? own[0];
  const same = own.filter((l) => l.reason.kind === worst.reason.kind && l.version === worst.version);
  return {
    lanes: same,
    count: same.reduce((n, l) => n + l.count, 0),
    oldest: Math.min(...same.map((l) => l.oldest)),
    reason: worst.reason,
    stuck: worst.stuck,
  };
}

/** One sentence, for next to the runs that are waiting. */
export function whyWaiting(lane: Pick<Lane, "queue" | "reason" | "slots">, now: number): string {
  const { reason, slots } = lane;
  switch (reason.kind) {
    case "version": {
      const version = shortVersion(reason.version);
      const queued = reason.unversioned ? "Queued without a version" : `Queued for ${version}`;
      if (reason.onQueue) {
        const not = reason.unversioned ? ", not the latest" : "";
        return `${queued}, but the workers on ${lane.queue} run ${shortVersion(reason.current)}${not}`;
      }
      const it = reason.unversioned ? `the latest, ${version},` : "that";
      return `${queued}, and no worker has run ${it} ${sinceWhen(reason.lastStart, now)}`;
    }
    case "full":
      if (slots && isFull(slots)) {
        if (slots.total === 1) return "One at a time, behind the run that has the slot";
        if (slots.total !== null) return `All ${count(slots.total)} slots are taken`;
        return `A worker takes ${count(slots.perWorker ?? 0)} at a time`;
      }
      return "Every slot of the queue is taken";
    case "rate":
      return `At most ${rateLimit(reason.max, reason.periodSec)}`;
    case "idle":
      return slots && (slots.total ?? slots.perWorker) !== null
        ? "Slots are free, but no worker is taking these"
        : "No worker is taking these";
    case "soon":
      return "";
  }
}

/** The same in a few words, for a column of them. */
export function waitInBrief(lane: Pick<Lane, "reason" | "slots">, now: number): string {
  const { reason, slots } = lane;
  switch (reason.kind) {
    case "version":
      return reason.onQueue
        ? `Stuck. The workers here run ${shortVersion(reason.current)}`
        : `Stuck. No ${shortVersion(reason.version)} worker ${sinceWhen(reason.lastStart, now)}`;
    case "full":
      if (!slots || !isFull(slots)) return "Every slot is taken";
      if (slots.total === 1) return "One runs at a time";
      return slots.total !== null
        ? `All ${count(slots.total)} slots are taken`
        : `${count(slots.perWorker ?? 0)} at a time per worker`;
    case "rate":
      return `At most ${rateLimit(reason.max, reason.periodSec)}`;
    case "idle":
      return slots && (slots.total ?? slots.perWorker) !== null
        ? "Slots are free, but none has started"
        : "No worker takes these";
    case "soon":
      return "Waiting for a worker";
  }
}

/** `6 waiting for a 1.44.1 worker`, for a list of queues. */
export function waitingInShort(n: number, lane: Pick<Lane, "reason" | "slots">): string {
  const waiting = `${count(n)} waiting`;
  const { reason, slots } = lane;
  switch (reason.kind) {
    case "version":
      return `${waiting} for a ${shortVersion(reason.version)} worker`;
    case "idle":
      return slots && (slots.total ?? slots.perWorker) !== null
        ? `${waiting}, though slots are free`
        : `${waiting}, and nothing takes them`;
    case "full": {
      const limit = slots?.total ?? slots?.perWorker;
      return limit ? `${waiting} behind ${limit === 1 ? "1 slot" : `${count(limit)} slots`}` : waiting;
    }
    default:
      return waiting;
  }
}

export type QueueRow = {
  name: string;
  state: string;
  note: string;
  used: number;
  total: number | null;
  waiting: number;
  stuck: boolean;
  busy: boolean;
  /** When the run that has waited longest was queued. */
  oldest: number;
};

/** Every queue in one line, those that need a look first. */
export function queueRows(live: Live, now: number): QueueRow[] {
  const all = lanes(live, now);
  const rank = (q: QueueRow) => (q.stuck ? 0 : q.waiting > 0 ? 1 : q.used > 0 ? 2 : q.busy ? 3 : 4);
  return live.queues
    .map((queue) => {
      const worst = worstWait(all, queue.name);
      const next = nextDelayed(live, queue.name);
      const going = queue.running > 0 ? `${count(queue.running)} running` : "";
      const later = queue.delayed > 0 ? `${count(queue.delayed)} start later` : "";
      const slots = queueSlots(queue);
      const limit = slots.total ?? slots.perWorker;
      return {
        name: queue.name,
        state: worst
          ? waitingInShort(worst.count, worst.lanes[0])
          : [going, later].filter(Boolean).join(", ") || "Idle",
        note: worst
          ? `Oldest ${duration(now - worst.oldest)}`
          : next !== null
            ? `Next at ${when(next, now)}`
            : "Nothing waiting",
        used: slots.used,
        // More run than one worker takes when there are several workers.
        total: limit === null ? null : Math.max(limit, slots.used),
        waiting: queue.waiting,
        stuck: worst?.stuck ?? false,
        busy: queue.waiting + queue.running + queue.delayed > 0,
        oldest: worst?.oldest ?? Infinity,
      };
    })
    .sort((a, b) => rank(a) - rank(b) || a.oldest - b.oldest || b.used - a.used);
}

function nextDelayed(live: Live, queue: string): number | null {
  const times = live.waiting
    .filter((g) => g.delayed && g.queue_name === queue)
    .flatMap((g) => g.runs.flatMap((r) => r.delay_until_ms ?? []));
  return times.length === 0 ? null : Math.min(...times);
}

export function sinceWhen(ms: number | null, now: number): string {
  return ms === null ? "in the last day" : `since ${when(ms, now)}`;
}

/** `50 a minute`, `10 in 30 s`. */
export function rateLimit(max: number, periodSec: number): string {
  const unit = { 1: "a second", 60: "a minute", 3600: "an hour", 86400: "a day" }[periodSec];
  return unit ? `${count(max)} ${unit}` : `${count(max)} in ${duration(periodSec * 1000)}`;
}

/** What a queue allows: `5 at a time, 50 a minute`. */
export function limitsInWords(limits: QueueLimits | null): string {
  if (limits === null) return "Declared in code, so its limits aren’t known";
  const parts: string[] = [];
  if (limits.concurrency !== null) parts.push(`${inWords(limits.concurrency)} at a time`);
  if (limits.worker_concurrency !== null) {
    parts.push(`${inWords(limits.worker_concurrency)} per worker`);
  }
  if (limits.partition_concurrency !== null) {
    parts.push(`${inWords(limits.partition_concurrency)} per partition`);
  }
  if (limits.partition_worker_concurrency !== null) {
    parts.push(`${inWords(limits.partition_worker_concurrency)} per partition and worker`);
  }
  if (limits.rate_limit_max !== null && limits.rate_limit_period_sec !== null) {
    parts.push(rateLimit(limits.rate_limit_max, limits.rate_limit_period_sec));
  }
  const text = parts.length > 0 ? parts.join(", ") : "no limits";
  return text.charAt(0).toUpperCase() + text.slice(1);
}

