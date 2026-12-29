/** What to say about one run on its own page: a headline, the sentences under it, and the
 * facts beside them. */
import type { FamilyRun, RunDetail, RunFork, Usual } from "./api";
import {
  descend,
  failedFirst,
  isStart,
  ranFor,
  type Piece,
  type Run,
} from "./family";
import {
  clockSeconds,
  count,
  daysAgo,
  duration,
  elapsed,
  fullTime,
  inWords,
  InWords,
  list,
  plural,
  shortId,
  shortVersion,
  soFar,
  whenInText,
} from "./format";
import { queuesHref, runHref } from "./links";
import { whyWaiting, type Lane } from "./queues";
import { isFailed, isOverdue, isRunning, known } from "./runs";
import { inLine } from "./values";
import type { Words } from "./words";

export type Story = { title: string; text: Words };

const SECOND = 1000;

/** Joins sentences with spaces. */
function together(sentences: (Words | null | undefined | false)[]): Words {
  const out: Words = [];
  for (const sentence of sentences) {
    if (!sentence || sentence.length === 0) continue;
    if (out.length > 0) out.push(" ");
    out.push(...sentence);
  }
  return out;
}

export function story(
  detail: RunDetail,
  root: Run,
  path: Piece[],
  now: number,
  lane: Lane | null = null,
): Story {
  const { record } = root;
  const usual = detail.usual[record.name ?? ""];
  if (root.live) {
    if (root.began === null) return queued(record, now, lane);
    return going(detail, root, now, usual);
  }
  const ran = ranFor(root, now) ?? 0;
  const rerun = reruns(detail, root);
  if (record.status === "MAX_RECOVERY_ATTEMPTS_EXCEEDED") {
    return {
      title: `Gave up after ${plural(record.recovery_attempts ?? 0, "start")}`,
      text: together([["Every start was cut short before the run was done."], lastFinished(root, now), rerun]),
    };
  }
  if (root.failed) {
    return {
      title: `Failed after ${duration(ran)}`,
      text: together([...howItFailed(root), tookOver(root), rerun]),
    };
  }
  if (record.status === "CANCELLED") return cancelled(root, now, rerun);
  return {
    title: `Finished in ${duration(ran)}`,
    text: together([
      timeSpent(path, root),
      // With steps to skip it had less to do than others.
      root.copied.length === 0 && compared(ran, usual),
      tookOver(root),
      failedInside(root),
      startsNeeded(record),
      rerun,
    ]),
  };
}

// --- unfinished -------------------------------------------------------------------

function queued(record: FamilyRun, now: number, lane: Lane | null): Story {
  const created = Date.parse(record.created_at);
  const delay = record.delay_until === null ? 0 : Date.parse(record.delay_until);
  const on: Words = record.queue_name
    ? ["on ", { code: record.queue_name, href: queuesHref({ queue: record.queue_name }) }]
    : ["in the queue"];
  if (delay > now) {
    return {
      title: `Starts ${daysAgo(delay, now) === 0 ? "at " : ""}${whenInText(delay, now)}`,
      text: together([["It was put ", ...on, ` ${whenAt(created, now)} with a delay.`]]),
    };
  }
  const why = lane ? whyWaiting(lane, now) : null;
  return {
    title: `Queued for ${elapsed(now - created)}`,
    text: together([
      why ? [`${why}.`] : ["It waits ", ...on, "."],
      record.recovery_attempts ? startsNeeded(record) : null,
    ]),
  };
}

function going(detail: RunDetail, root: Run, now: number, usual: Usual | undefined): Story {
  const { record } = root;
  const last = root.pieces.at(-1);
  const since = last?.start ?? root.created;
  const deadline = record.deadline_at === null ? null : Date.parse(record.deadline_at);
  const limit: Words | null =
    deadline !== null && deadline > now ? [`DBOS cancels it ${whenAt(deadline, now)}.`] : null;
  const again = (record.recovery_attempts ?? 1) > 1 ? startsNeeded(record) : null;

  if (last?.kind === "message" || last?.kind === "sleep") {
    const until = record.wait?.until_ms ?? null;
    const comesFirst = until !== null && (deadline === null || until <= deadline);
    if (last.kind === "sleep") {
      return {
        title: until === null ? "Asleep" : `Asleep until ${whenInText(until, now)}`,
        text: together([
          [`It has slept for ${elapsed(now - since)}.`],
          lastEvent(detail, root),
          comesFirst ? null : limit,
          again,
        ]),
      };
    }
    return {
      title: `Waiting for a message since ${whenInText(since, now)}`,
      text: together([
        lastEvent(detail, root),
        until === null
          ? null
          : comesFirst || limit === null
            ? [`It stops waiting ${whenAt(until, now)}.`]
            : limit,
        unreadMessages(detail, root, now),
        again,
      ]),
    };
  }

  const pending = root.children.filter((c) => c.live);
  if (last?.kind === "child" && pending.length > 0) {
    const [first] = pending;
    return {
      title:
        pending.length === 1
          ? `Waiting for ${first.name}`
          : `Waiting for ${plural(pending.length, "run")} it started`,
      text: together([
        pending.length === 1
          ? [{ code: first.id, href: runHref(first.id) }, ` ${whatItDoes(first, now)}.`]
          : [`${upTo(pending, 3)} aren’t done.`],
        again,
        limit,
      ]),
    };
  }

  const ran = now - (root.began ?? now);
  const late = isOverdue(root.began ?? now, usual, now);
  const past = known(usual);
  return {
    title: `Running for ${elapsed(ran)}`,
    text: together([
      late && past ? [`Usually it takes ${duration(past.p50_ms)}.`] : null,
      lastFinished(root, now),
      // Said where it matters: with nothing recorded for long, the run may well be busy.
      now - since > 30 * SECOND ? ["DBOS records a step once it is done, not when it starts."] : null,
      again,
      limit,
      late || !past ? null : [`Usually it takes ${duration(past.p50_ms)}.`],
    ]),
  };
}

function whatItDoes(run: Run, now: number): string {
  if (run.began === null) return `has been queued for ${elapsed(now - run.created)}`;
  const last = run.pieces.at(-1);
  if (last?.kind === "sleep") return `has been asleep for ${elapsed(now - last.start)}`;
  if (last?.kind === "message") return `has waited for a message for ${elapsed(now - last.start)}`;
  return `has been running for ${elapsed(now - run.began)}`;
}

const upTo = (runs: Run[], n: number) =>
  runs.length <= n
    ? list(runs.map((r) => r.name))
    : `${runs
        .slice(0, n - 1)
        .map((r) => r.name)
        .join(", ")} and ${runs.length - n + 1} more`;

function lastEvent(detail: RunDetail, root: Run): Words | null {
  const latest = detail.events
    .filter((e) => e.workflow_id === root.id)
    .map((event) => ({ event, at: event.history.at(-1)?.completed_at ?? "" }))
    .sort((a, b) => a.at.localeCompare(b.at))
    .at(-1)?.event;
  if (!latest) return null;
  const value = inLine(latest.value_decoded, 90);
  const name = { code: latest.key };
  return value === null ? ["Its last event is ", name, "."] : ["Its last event, ", name, ", is ", { code: value }, "."];
}

function unreadMessages(detail: RunDetail, root: Run, now: number): Words | null {
  const unread = detail.messages.filter((m) => m.workflow_id === root.id && !m.consumed);
  if (unread.length === 0) return null;
  if (unread.length > 1) {
    return [`${inWords(unread.length)} messages came, but the run hasn’t read them.`].map(
      (s) => s.charAt(0).toUpperCase() + s.slice(1),
    );
  }
  const [{ topic, created_at }] = unread;
  const at = whenAt(Date.parse(created_at), now);
  return topic === null
    ? [`A message came ${at}, but the run hasn’t read it.`]
    : [`A message came ${at}, on the topic `, { code: topic }, ", but the run hasn’t read it."];
}

/** `at 14:36`, `yesterday at 14:36`. */
function whenAt(ms: number, now: number): string {
  const text = whenInText(ms, now);
  return text.length === 5 ? `at ${text}` : `${text.slice(0, -6)} at ${text.slice(-5)}`;
}

// --- finished ---------------------------------------------------------------------

function howItFailed(root: Run): Words[] {
  const { error_type, error_message } = root.record;
  const out: Words[] = [];
  if (error_message) {
    out.push([...(error_type ? [{ code: error_type }, ": "] : []), sentence(error_message)]);
  } else {
    out.push([error_type ? { code: error_type } : "Its error can’t be decoded", "."]);
  }
  const [origin] = failedFirst(root);
  if (origin && origin !== root) {
    const at = origin.steps.findLast((s) => s.has_error && !isStart(s));
    const same = origin.record.error_message === error_message;
    out.push([
      "It began with ",
      { code: origin.name, href: runHref(origin.id), title: origin.id },
      ...(at ? [", which failed at ", { code: at.function_name }] : [", which failed"]),
      ...(origin.record.error_message && !same ? [`: ${sentence(origin.record.error_message)}`] : ["."]),
    ]);
  } else {
    const at = root.steps.at(-1);
    if (at?.has_error && !isStart(at)) out.push(["It failed at ", { code: at.function_name }, "."]);
    else if (at) out.push(["No step failed, so this came from the workflow itself."]);
  }
  return out;
}

const sentence = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`);

function cancelled(root: Run, now: number, rerun: Words | null): Story {
  const { record } = root;
  const ended = root.ended ?? now;
  // DBOS clears the start time of a run it cancels, so that its first step is all there
  // is to go by.
  const started = root.steps.length > 0;
  const overdue = record.deadline_at !== null && ended >= Date.parse(record.deadline_at) - SECOND;
  const limit = record.workflow_timeout_ms;
  return {
    title: started
      ? `Cancelled after ${duration(ended - (root.began ?? root.created))}`
      : "Cancelled before it started",
    text: together([
      overdue && limit !== null ? [`It reached its time limit of ${duration(limit)}.`] : null,
      root.pieces.at(-1)?.kind === "sleep"
        ? ["It was asleep then."]
        : root.pieces.at(-1)?.kind === "message"
          ? ["It was waiting for a message then."]
          : started
            ? lastFinished(root, now)
            : null,
      rerun,
    ]),
  };
}

function lastFinished(root: Run, now: number): Words {
  const step = root.steps.findLast((s) => !s.function_name.startsWith("DBOS.") && !isStart(s) && s.completed_at !== null);
  if (!step) return ["No step has finished."];
  const at = Date.parse(step.completed_at as string);
  return ["The last step to finish was ", { code: step.function_name }, `, ${whenAt(at, now)}.`];
}

/** Whichever wait took most of the time, if one did. */
function timeSpent(path: Piece[], root: Run): Words | null {
  const spent = new Map<string, { ms: number; piece: Piece }>();
  for (const piece of path) {
    if (piece.kind !== "sleep" && piece.kind !== "message" && piece.kind !== "queued") continue;
    const key = `${piece.kind} ${piece.kind === "queued" ? piece.run.id : ""}`;
    const sum = spent.get(key) ?? { ms: 0, piece };
    sum.ms += (piece.end ?? piece.start) - piece.start;
    spent.set(key, sum);
  }
  const most = [...spent.values()].sort((a, b) => b.ms - a.ms)[0];
  const total = (root.ended ?? 0) - root.created;
  if (!most || most.ms < SECOND || most.ms < total / 3) return null;
  const took = duration(most.ms);
  if (most.piece.kind === "sleep") return [`It slept for ${took} of that.`];
  if (most.piece.kind === "message") return [`It waited ${took} of that for a message.`];
  if (most.piece.run === root) return [`Before that it was queued for ${took}.`];
  return [`For ${took} of that, `, { code: most.piece.run.name }, " was queued."];
}

function compared(ran: number, usual: Usual | undefined): Words | null {
  const past = known(usual);
  if (!past) return null;
  const long = ran > past.p95_ms;
  return [`${long ? "That is long: usually" : "Usually"} it takes ${duration(past.p50_ms)}.`];
}

function tookOver({ record, copied }: Run): Words | null {
  const from = record.forked_from;
  if (from === null || copied.length === 0) return null;
  return ["It took over its first steps from ", { code: shortId(from), href: runHref(from), title: from }, "."];
}

/** For a run that succeeded all the same. */
function failedInside(root: Run): Words | null {
  const [first, ...others] = failedFirst(root);
  if (!first) return null;
  const name = { code: first.name, href: runHref(first.id), title: first.id };
  return others.length === 0
    ? ["One run inside it failed, ", name, "."]
    : [`${InWords(others.length + 1)} runs inside it failed, first of all `, name, "."];
}

function startsNeeded(record: FamilyRun): Words | null {
  const starts = record.recovery_attempts ?? 0;
  if (starts < 2) return null;
  return isRunning(record.status)
    ? [`This is start number ${starts}, after its worker went away.`]
    : [`It took ${inWords(starts)} starts, because its worker went away.`];
}

function reruns(detail: RunDetail, root: Run): Words | null {
  const forks = detail.forks.filter((f) => f.forked_from === root.id);
  const [latest] = forks;
  if (!latest) return null;
  return [
    forks.length === 1 ? "It was run again as " : `It was run again ${inWords(forks.length)} times, last as `,
    { code: shortId(latest.workflow_id), href: runHref(latest.workflow_id), title: latest.workflow_id },
    `, which ${forkState(latest)}.`,
  ];
}

function forkState(fork: RunFork): string {
  if (isFailed(fork.status)) return "failed too";
  if (fork.status === "SUCCESS") return "succeeded";
  if (fork.status === "CANCELLED") return "was cancelled";
  return isRunning(fork.status) ? "is running" : "is queued";
}

// --- facts ------------------------------------------------------------------------

export type Fact = { label: string; value: string; code?: boolean; href?: string; title?: string };

export function facts(detail: RunDetail, root: Run, now: number): Fact[] {
  const { record } = root;
  const ran = ranFor(root, now);
  const time = (ms: number) => (daysAgo(ms, now) === 0 ? clockSeconds(ms) : fullTime(ms));
  const queueFor = record.priority ? `, priority ${record.priority}` : "";
  const version = record.application_version;
  const outdated = version !== null && detail.latest_version !== null && version !== detail.latest_version;
  const user = [record.authenticated_user, record.assumed_role].filter(Boolean);
  const all: (Fact | null)[] = [
    ran === null
      ? { label: "Queued for", value: elapsed(now - root.created) }
      : { label: root.live ? "Running for" : "Ran for", value: root.live ? soFar(ran) : duration(ran) },
    (record.recovery_attempts ?? 0) > 0 ? { label: "Attempt", value: String(record.recovery_attempts) } : null,
    version === null
      ? null
      : {
          label: "Version",
          value: shortVersion(version),
          code: true,
          title: outdated ? `${version}. The latest is ${detail.latest_version}.` : version,
        },
    record.queue_name === null
      ? null
      : {
          label: "Queue",
          value: record.queue_name + queueFor,
          href: queuesHref({ queue: record.queue_name }),
        },
    { label: record.queue_name === null ? "Started at" : "Queued at", value: time(root.created) },
    record.deduplication_id === null
      ? null
      : { label: "One at a time per", value: record.deduplication_id, code: true },
    record.queue_partition_key === null
      ? null
      : { label: "Partition", value: record.queue_partition_key, code: true },
    record.schedule_name === null
      ? null
      : {
          label: "Schedule",
          value: record.schedule_name,
          href: queuesHref({ schedule: record.schedule_name }),
        },
    user.length === 0 ? null : { label: "Started by", value: user.join(", ") },
    record.forked_from === null
      ? null
      : {
          label: "Rerun of",
          value: shortId(record.forked_from),
          code: true,
          href: runHref(record.forked_from),
          title: record.forked_from,
        },
    record.executor_id === null ? null : { label: "Worker", value: record.executor_id, code: true },
    record.workflow_timeout_ms === null
      ? null
      : { label: "Time limit", value: duration(record.workflow_timeout_ms) },
    record.class_name === null
      ? null
      : { label: "Class", value: [record.class_name, record.config_name].filter(Boolean).join(", "), code: true },
    ...attributes(record.attributes),
  ];
  return all.filter((f) => f !== null);
}

function attributes(value: unknown): Fact[] {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return [{ label: "Attributes", value: value as string }];
    }
  }
  if (parsed === null || parsed === undefined) return [];
  if (typeof parsed !== "object" || Array.isArray(parsed)) {
    return [{ label: "Attributes", value: JSON.stringify(parsed) }];
  }
  return Object.entries(parsed).map(([label, v]) => ({
    label,
    value: typeof v === "string" ? v : JSON.stringify(v),
  }));
}

/** `13 runs, one failed send_batch`. */
export function familyInShort(root: Run): string {
  const runs = descend(root);
  if (runs.length === 1) return root.failed ? "One run, which failed" : "One run";
  const failed = failedFirst(root);
  const size = `${count(runs.length)} runs`;
  if (failed.length === 0) return size;
  const names = new Set(failed.map((r) => r.name));
  const what = names.size === 1 ? `failed ${[...names][0]}` : "failed";
  return `${size}, ${inWords(failed.length)} ${what}`;
}
