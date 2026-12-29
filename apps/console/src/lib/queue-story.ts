/**
 * What the queues and schedules screen says, worked out from what DBOS records: which
 * runs wait and for which version, which hold a slot, and when schedules ran.
 *
 * What it doesn't record stays open in the text as well: which workers listen to a
 * queue, and why nothing ran at a time a schedule was due.
 */
import type {
  Activity,
  HeldSlot,
  Live,
  LiveRun,
  QueueActivity,
  QueueLimits,
  QueueState,
  Usual,
} from "./api";
import type { GlyphKind } from "./components/Glyph.svelte";
import {
  atWhen,
  capitalize,
  count,
  DAY,
  duration,
  elapsed,
  HOUR,
  InWords,
  inWords,
  list,
  shortId,
  shortVersion,
  when,
} from "./format";
import { groupBy } from "./group-by";
import { queuesHref, runHref, workflowHref } from "./links";
import { type Figure, IN_RANGE, trend } from "./overview";
import {
  isFull,
  type Lane,
  lanes,
  queueSlots,
  type QueueWait,
  rateLimit,
  sinceWhen,
  type Slots,
  waitInBrief,
  whyWaiting,
  worstWait,
} from "./queues";
import { doing, known } from "./runs";
import type { ScheduleLine } from "./schedule-story";
import { timesMissed, timesRan } from "./schedules";
import { lastStartOn } from "./versions";
import type { Words } from "./words";

/** DBOS's own, for schedules without a queue, forks and runs it starts again. */
export const INTERNAL_QUEUE = "_dbos_internal_queue";

const MINUTE = 60_000;
/** Waiting for longer than this is worth a remark. */
const LONG_MS = MINUTE;
/** A slow wait this soon after a deploy is worth connecting with it. */
const SOON_AFTER_DEPLOY_MS = 30 * MINUTE;

export type QueueLine = {
  name: string;
  live: QueueState | null;
  past: QueueActivity | null;
  limits: QueueLimits | null;
  slots: Slots;
  /** Runs that have waited for a while, by what they wait for. */
  backlog: QueueWait | null;
  waiting: number;
  running: number;
  delayed: number;
  glyph: GlyphKind;
  /** `6 waiting`, `4 running`, `None waiting`. */
  state: string;
  /** `oldest 5 h 24 min`, `usually 872 ms`. */
  note: string;
  /** What to write beside its bars. */
  remark: { text: string; strong: boolean } | null;
  /** When its delayed runs start. */
  later: number[];
  /** Runs that hold a slot, longest first. */
  holders: Holder[];
};

export type Holder = HeldSlot & { run: LiveRun | null; late: boolean };

export function queueLines(live: Live, activity: Activity, now: number): QueueLine[] {
  const all = lanes(live, now);
  const names = new Set([...live.queues, ...activity.queues].map((q) => q.name));
  const rank = (l: QueueLine) => (l.backlog?.stuck ? 0 : l.backlog ? 1 : isUnused(l) ? 3 : 2);
  return [...names]
    .map((name) => queueLine(name, all, live, activity, now))
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        (a.backlog && b.backlog ? a.backlog.oldest - b.backlog.oldest : 0) ||
        (b.past?.wait_max_ms ?? 0) - (a.past?.wait_max_ms ?? 0) ||
        a.name.localeCompare(b.name),
    );
}

const isUnused = (l: Pick<QueueLine, "past" | "waiting" | "running" | "delayed">) =>
  l.past?.last_used_ms == null && l.waiting + l.running + l.delayed === 0;

function queueLine(name: string, all: Lane[], live: Live, activity: Activity, now: number): QueueLine {
  const current = live.queues.find((q) => q.name === name) ?? null;
  const past = activity.queues.find((q) => q.name === name) ?? null;
  const wait = worstWait(all, name);
  const backlog = wait && (wait.stuck || now - wait.oldest > LONG_MS) ? wait : null;
  const [waiting, running, delayed] = [
    current?.waiting ?? 0,
    current?.running ?? 0,
    current?.delayed ?? 0,
  ];
  const line = {
    name,
    live: current,
    past,
    limits: current?.limits ?? past?.limits ?? null,
    slots: current ? queueSlots(current) : { used: 0, total: null, perWorker: null },
    backlog,
    waiting,
    running,
    delayed,
    later: live.waiting
      .filter((g) => g.delayed && g.queue_name === name)
      .flatMap((g) => g.runs.flatMap((r) => r.delay_until_ms ?? [])),
    holders: holdersOf(name, live, past, now),
  };
  const busy = waiting + running > 0;
  return {
    ...line,
    glyph: backlog?.stuck ? "warn" : busy ? "run" : isUnused(line) || delayed > 0 ? "wait" : "ok",
    ...stateOf(line, wait, now),
    remark: remarkOn(line, live, now),
  };
}

function stateOf(
  line: Pick<QueueLine, "past" | "waiting" | "running" | "delayed">,
  wait: QueueWait | null,
  now: number,
): { state: string; note: string } {
  const later = line.delayed > 0 ? `${count(line.delayed)} start later` : "";
  const usual = line.past?.wait_p50_ms ?? null;
  const usually = usual === null ? "" : `usually ${duration(usual)}`;
  if (line.waiting > 0 && wait) {
    return { state: `${count(line.waiting)} waiting`, note: `oldest ${elapsed(now - wait.oldest)}` };
  }
  if (line.running > 0) return { state: `${count(line.running)} running`, note: later || usually };
  if (later) return { state: later, note: usually };
  return isUnused(line) ? { state: "Unused", note: "" } : { state: "None waiting", note: usually };
}

// --- who has the slots ----------------------------------------------------------

/** Longer than this many times the 95th percentile is no longer just a slow one. */
const FAR_BEYOND = 3;

function isLate(name: string | null, started: number, usual: Live["usual"], now: number): boolean {
  const past = known(usual[name ?? ""]);
  return past !== null && now - started > Math.max(FAR_BEYOND * past.p95_ms, past.p95_ms + MINUTE);
}

function holdersOf(queue: string, live: Live, past: QueueActivity | null, now: number): Holder[] {
  const going = live.runs.filter((r) => r.queue_name === queue);
  // The live payload has the runs that have been going longest, not all of a busy queue's.
  const complete = live.runs.length >= live.running + live.suspended;
  const slots: HeldSlot[] = complete || !past || past.holding.length <= going.length ? going : past.holding;
  return slots
    .map((s) => ({
      workflow_id: s.workflow_id,
      name: s.name,
      label: s.label,
      partition: s.partition,
      started_ms: s.started_ms,
      deadline_ms: s.deadline_ms,
      run: going.find((r) => r.workflow_id === s.workflow_id) ?? null,
      late: isLate(s.name, s.started_ms, live.usual, now),
    }))
    .sort((a, b) => a.started_ms - b.started_ms);
}

/** When the next runs should start if each takes as long as usual, or null without
 * anything to go by. */
export function expectedStarts(lane: Lane, holders: Holder[], usual: Live["usual"], now: number): number[] | null {
  const took = (name: string | null): Usual | null => known(usual[name ?? ""]);
  const each = took(lane.names[0])?.p50_ms;
  if (lane.reason.kind !== "full" || lane.names.length !== 1 || each === undefined) return null;
  const before = holders.filter((h) => lane.partition === null || h.partition === lane.partition);
  const free = before.map((h) => Math.max(now, h.started_ms + (took(h.name)?.p50_ms ?? each)));
  const slots = lane.slots?.total ?? lane.slots?.used ?? 0;
  while (free.length < Math.min(slots, 200)) free.push(now);
  if (free.length === 0) return null;
  return Array.from({ length: Math.min(lane.count, 500) }, () => {
    const next = free.indexOf(Math.min(...free));
    const start = free[next];
    free[next] += each;
    return start;
  });
}

// --- beside the bars ------------------------------------------------------------

function remarkOn(
  line: Omit<QueueLine, "glyph" | "state" | "note" | "remark">,
  live: Live,
  now: number,
): QueueLine["remark"] {
  const { backlog, past } = line;
  if (backlog) {
    const [lane] = backlog.lanes;
    const brief = waitInBrief(lane, now);
    switch (backlog.reason.kind) {
      case "version":
        return { text: whyWaiting(lane, now), strong: true };
      case "idle": {
        const usually = lane.usualWait === null ? "" : `. It usually takes ${duration(lane.usualWait)}`;
        return { text: `${brief}${usually}`, strong: true };
      }
      case "full": {
        const last = lastStart(backlog, line.holders, live, now);
        const which = lane.count === 1 ? "it" : "the last one";
        const so = last === null ? "" : `, so ${which} starts around ${when(last, now)}`;
        return { text: `${brief}${so}`, strong: false };
      }
      case "rate":
        return { text: brief, strong: false };
      case "soon":
        return null;
    }
  }
  if (past && past.slow > 0) {
    return { text: `${count(past.slow)} waited over 10 s, up to ${duration(past.wait_max_ms)}`, strong: false };
  }
  return null;
}

function lastStart(backlog: QueueWait, holders: Holder[], live: Live, now: number): number | null {
  if (backlog.lanes.length !== 1) return null;
  const starts = expectedStarts(backlog.lanes[0], holders, live.usual, now);
  return starts !== null && starts.length === backlog.count ? (starts.at(-1) ?? null) : null;
}

// --- one queue ------------------------------------------------------------------

/** Whether it is known why its runs wait. Otherwise it has room, and only hasn't been
 * waiting for long enough to say that something is wrong. */
const isBusy = (line: QueueLine) => line.running > 0 || line.backlog?.reason.kind !== "soon";

/** Its state in a few words, for the head of the pane. */
export function queueWord(line: QueueLine): string {
  const { backlog, waiting, running, delayed } = line;
  if (backlog?.reason.kind === "version") {
    return `${InWords(backlog.count)} ${backlog.count === 1 ? "run" : "runs"} can’t start`;
  }
  if (backlog?.stuck) return "Nothing is taking its runs";
  if (backlog) return isBusy(line) ? "Busy, but moving" : "Waiting for a worker";
  const parts = [
    waiting > 0 ? `${count(waiting)} waiting` : "",
    running > 0 ? `${count(running)} running` : "",
    delayed > 0 ? `${count(delayed)} start later` : "",
  ].filter(Boolean);
  if (parts.length > 0) return parts.join(", ");
  return isUnused(line) ? "Unused" : "Keeping up";
}

/** The workflows whose runs go through it. */
export function queueNames(line: QueueLine, activity: Activity, live: Live): string[] {
  const seen = groupBy(line.past?.runs ?? [], ([, , i]) => activity.names[i]);
  const names = [...seen].sort((a, b) => b[1].length - a[1].length).map(([name]) => name);
  const now = live.waiting.filter((g) => g.queue_name === line.name).map((g) => g.name);
  return [...new Set([...now, ...line.holders.map((h) => h.name), ...names])].filter((n) => n !== null);
}

export type Note = {
  tone: "warn" | "fail" | "plain";
  title: string;
  text: Words;
  /** What somebody can do about it, and the call that does it. */
  fix?: { text: string; code: string };
};

const NOTES_AT_MOST = 2;

export function queueNotes(line: QueueLine, activity: Activity, live: Live, now: number): Note[] {
  return [
    ...(line.backlog ? [waitNote(line, line.backlog, live, now)] : []),
    ...lateNote(line, live, now),
    ...(line.past && !line.backlog ? slowNote(line.past, activity, now) : []),
  ]
    .filter((n) => n !== null)
    .slice(0, NOTES_AT_MOST);
}

function waitNote(line: QueueLine, backlog: QueueWait, live: Live, now: number): Note | null {
  const { reason, count: n } = backlog;
  const [lane] = backlog.lanes;
  switch (reason.kind) {
    case "version": {
      const [version, current] = [shortVersion(reason.version), shortVersion(reason.current)];
      const passed = passedBy(line, backlog);
      const start = `Start a ${version} worker${reason.onQueue ? " for this queue" : ""}.`;
      if (reason.unversioned) {
        return {
          tone: "warn",
          title: "Queued without a version",
          text: [
            `DBOS only hands ${n === 1 ? "it" : "them"} to a worker on the latest version, ${version}. ` +
              (reason.onQueue
                ? `The workers on this queue run ${current}.`
                : `None has run that ${sinceWhen(reason.lastStart, now)}.`) +
              passed,
          ],
          fix: {
            text: `${start} Or, if ${current} is the one that should run, make it the latest.`,
            code: `DBOS.set_latest_application_version("${reason.current}")`,
          },
        };
      }
      return {
        tone: "warn",
        title: `Queued for ${version}`,
        text: [
          (reason.onQueue
            ? `The workers on this queue run ${current}`
            : `No worker has run that version ${sinceWhen(reason.lastStart, now)}` +
              (reason.isLatest ? `, though it is the latest` : "")) +
            `, and DBOS only hands a run to a worker on the same version.${passed}`,
        ],
        fix: {
          text:
            `${start} Or fork ${n === 1 ? "it" : "them"} onto ${current}, and ` +
            `cancel ${n === 1 ? "this one so it" : `these ${inWords(n)} so they`} can’t run twice.`,
          code: `DBOS.fork_workflow(id, 1, application_version="${reason.current}")`,
        },
      };
    }
    case "idle": {
      const since = reason.lastStart === null ? null : now - reason.lastStart;
      const limited = line.slots.total !== null || line.slots.perWorker !== null;
      const last = reason.lastStart === null ? "" : ` The last run was taken ${atWhen(reason.lastStart, now)}.`;
      const onIt = lane.version === null ? null : lastStartOn(live.versions, lane.version, null);
      const ruledOut = [
        limited ? "slots are free" : "",
        onIt !== null && onIt > (reason.lastStart ?? 0) ? "the versions match" : "",
      ].filter(Boolean);
      const but = ruledOut.length > 0 ? `${capitalize(ruledOut.join(" and "))}. ` : "";
      return {
        tone: "warn",
        title: since === null ? "None started in the last day" : `None started in ${elapsed(since)}`,
        text: [
          `${but}DBOS doesn’t record which workers listen to a queue, so check that one still does.${last}`,
        ],
      };
    }
    case "full": {
      const slots = lane.slots && isFull(lane.slots) ? lane.slots : line.slots;
      const last = lastStart(backlog, line.holders, live, now);
      const usual = known(live.usual[lane.names[0] ?? ""]);
      const which = n === 1 ? "it" : `the last of the ${inWords(n)}`;
      return {
        tone: "plain",
        title:
          slots.total === 1
            ? "One at a time"
            : slots.total !== null
              ? `All ${count(slots.total)} slots are taken`
              : `${count(slots.perWorker ?? 0)} at a time on each worker`,
        text:
          last !== null && usual
            ? [
                `A run usually takes ${duration(usual.p50_ms)}, so ${which} should start around ${when(last, now)}.`,
              ]
            : ["The next ones start as others finish."],
      };
    }
    case "rate":
      return {
        tone: "plain",
        title: `At most ${rateLimit(reason.max, reason.periodSec)}`,
        text: ["Runs start as fast as that allows."],
      };
    case "soon":
      return null;
  }
}

/** More runs than this may have been thinned out to what a chart can show. */
const SENT_IN_FULL = 700;

/** Runs queued after them that were started all the same. */
function passedBy({ past }: QueueLine, backlog: QueueWait): string {
  const newer = past?.runs.filter(([at]) => at > backlog.oldest).length ?? 0;
  if (past === null || newer === 0) return "";
  const them = backlog.count === 1 ? "it" : "them";
  if (past.taken > SENT_IN_FULL) return ` Newer runs have gone past ${them}.`;
  return newer === 1 ? ` One newer run has gone past ${them}.` : ` ${InWords(newer)} newer runs have gone past ${them}.`;
}

/** A slot that has been taken for far longer than its run usually needs. */
function lateNote(line: QueueLine, live: Live, now: number): Note[] {
  const late = line.holders.filter((h) => h.late);
  if (late.length === 0) return [];
  const [first] = late;
  const going = duration(now - first.started_ms);
  const usual = live.usual[first.name ?? ""];
  const end = first.deadline_ms === null ? "it has no timeout" : `it times out ${atWhen(first.deadline_ms, now)}`;
  return [
    {
      tone: "warn",
      title:
        late.length === 1
          ? `One slot has been taken for ${going}`
          : `${InWords(late.length)} slots have been taken for far longer than usual`,
      text: [
        { code: first.label ?? shortId(first.workflow_id), href: runHref(first.workflow_id) },
        `${late.length === 1 ? "" : ` has had one for ${going}. It`} usually takes ${duration(known(usual)?.p50_ms)}. `,
        ...(first.run
          ? [...withStep(doing(first.run, usual, now), first.run.last_step), `, and ${end}.`]
          : [`${capitalize(end)}.`]),
      ],
    },
  ];
}

/** `Last finished charge_card`, with the step's name in the code font. */
function withStep(sentence: string, step: string | null): Words {
  if (!step || !sentence.endsWith(step)) return [sentence];
  return [sentence.slice(0, -step.length), { code: step }];
}

function slowNote(past: QueueActivity, activity: Activity, now: number): Note[] {
  const { slow, slow_first_ms: first, slow_last_ms: last } = past;
  if (slow === 0 || first === null || last === null) return [];
  const longest = duration(past.wait_max_ms);
  const deploy = activity.deploys.find(
    (d) => first >= d.deployed_ms && first - d.deployed_ms < SOON_AFTER_DEPLOY_MS,
  );
  const after = deploy ? ` ${shortVersion(deploy.version)} was deployed ${atWhen(deploy.deployed_ms, now)}.` : "";
  return [
    {
      tone: "plain",
      title: slow === 1 ? "One run waited over 10 s" : `${InWords(slow)} runs waited over 10 s`,
      text: [
        slow === 1
          ? `It was queued ${atWhen(first, now)} and waited ${longest}.${after}`
          : `They were queued between ${when(first, now)} and ${when(last, now)}, and the longest wait was ${longest}.${after}`,
      ],
    },
  ];
}

/** `None running, up to 5 on each worker`. */
export function slotsInWords({ limits, slots }: Pick<QueueLine, "limits" | "slots">): string {
  const running = slots.used === 0 ? "None running" : `${count(slots.used)} running`;
  if (limits === null) return running;
  const { concurrency: all, worker_concurrency: each } = limits;
  if (all === null && each === null) return `${running}, and there’s no limit`;
  if (all === 1) return `${running}, and never more than 1`;
  const parts = [
    all === null ? "" : each === null ? count(all) : `${count(all)} in all`,
    each === null ? "" : `${count(each)} on each worker`,
  ];
  return `${running}, up to ${list(parts.filter(Boolean))}`;
}

/** What else is set for it, beside how many run at once. */
export function otherSettings(limits: QueueLimits | null): string {
  return [
    limits?.prioritized ? "Runs are taken by priority, then oldest first." : "",
    limits?.partitioned ? "It’s split into partitions." : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** `Two at once each, whatever the others do`. */
export function partitionLimit(limits: QueueLimits | null): string {
  const { partition_concurrency: all, partition_worker_concurrency: each } = limits ?? {};
  const parts = [all ? `${inWords(all)} at once each` : "", each ? `${inWords(each)} on each worker` : ""].filter(Boolean);
  return parts.length === 0 ? "" : `${capitalize(list(parts))}, whatever the others do.`;
}

// --- its runs -------------------------------------------------------------------

export type Entry = {
  id: string;
  kind: "running" | "waiting" | "later";
  /** Which one it is of those that wait. */
  place: number | null;
  label: string;
  note: string;
  time: string;
  late: boolean;
};

/** Runs that hold a slot, then those that wait in the order they are taken, then
 * those that start later. */
export function entries(line: QueueLine, live: Live, now: number): { title: string; entries: Entry[]; more: number } {
  const all = lanes(live, now).filter((l) => l.queue === line.name);
  // With one priority for all of them, it says nothing.
  const priorities = new Set(all.flatMap((l) => l.runs.map((r) => r.priority ?? 0)));
  const byPriority = priorities.size > 1;
  const room = (line.live?.partitions.length ?? 0) > 0 ? 5 : 8;
  const later = live.waiting.filter((g) => g.delayed && g.queue_name === line.name);
  const others = Math.min(room - 3, all.reduce((n, l) => n + l.runs.length, 0) + later.reduce((n, g) => n + g.runs.length, 0));

  const held: Entry[] = line.holders.slice(0, room - others).map((h) => ({
    id: h.workflow_id,
    kind: "running",
    place: null,
    label: h.label ?? h.name ?? shortId(h.workflow_id),
    note: [shortId(h.workflow_id), h.partition].filter(Boolean).join(", "),
    time: elapsed(now - h.started_ms),
    late: h.late,
  }));
  const waiting: Entry[] = all
    .flatMap((lane) => {
      const starts = expectedStarts(lane, line.holders, live.usual, now);
      return lane.runs.map((run, i) => ({ run, lane, start: starts?.[i] ?? null }));
    })
    .sort(
      (a, b) =>
        (byPriority ? (a.run.priority ?? 0) - (b.run.priority ?? 0) : 0) || a.run.created_ms - b.run.created_ms,
    )
    .map(({ run, lane, start }, i) => ({
      id: run.workflow_id,
      kind: "waiting",
      place: i + 1,
      label: run.label ?? lane.names[0] ?? shortId(run.workflow_id),
      note: [
        shortId(run.workflow_id),
        lane.partition,
        byPriority ? `priority ${run.priority ?? 0}` : "",
        start === null ? "" : `starts around ${when(start, now)}`,
      ]
        .filter(Boolean)
        .join(", "),
      time: elapsed(now - run.created_ms),
      late: false,
    }));
  const delayed: Entry[] = later
    .flatMap((g) => g.runs.map((run) => ({ run, name: g.name })))
    .sort((a, b) => (a.run.delay_until_ms ?? 0) - (b.run.delay_until_ms ?? 0))
    .map(({ run, name }) => ({
      id: run.workflow_id,
      kind: "later",
      place: null,
      label: run.label ?? name ?? shortId(run.workflow_id),
      note: shortId(run.workflow_id),
      time: run.delay_until_ms === null ? "" : atWhen(run.delay_until_ms, now),
      late: false,
    }));

  const shown = [...held, ...waiting, ...delayed].slice(0, room);
  const title =
    line.waiting > 0
      ? byPriority
        ? "Next in line, by priority"
        : held.length > 0
          ? "Running and waiting"
          : "Waiting, oldest first"
      : line.delayed > 0
        ? held.length > 0
          ? "Running and starting later"
          : "Starting later"
        : "Holding the slots";
  return { title, entries: shown, more: line.running + line.waiting + line.delayed - shown.length };
}

/** `your app`, a workflow or a schedule, and how many runs each has queued. */
export type Source = { name: string | null; count: number; href: string | null };

export function sources(line: QueueLine, activity: Activity, range: Activity["range"]): Source[] {
  const found = (line.past?.sources ?? []).map((s) => ({
    name: s.name,
    count: s.count,
    href:
      s.name === null
        ? null
        : s.kind === "schedule"
          ? queuesHref({ schedule: s.name }, range)
          : workflowHref(s.name, range),
  }));
  // Schedules that would use it, but didn't within the range.
  const idle = activity.schedules
    .filter((s) => (s.queue_name ?? INTERNAL_QUEUE) === line.name)
    .filter((s) => !line.past?.sources.some((x) => x.kind === "schedule" && x.name === s.name))
    .map((s) => ({ name: s.name, count: 0, href: queuesHref({ schedule: s.name }, range) }));
  return [...found, ...idle];
}

// --- the whole screen -----------------------------------------------------------

const link = (line: { name: string }) => ({ code: line.name, href: queuesHref({ queue: line.name }) });

/** `a, b and c`, of names in the code font. */
function names(all: Words): Words {
  return all.flatMap((w, i) => (i === 0 ? [w] : [i === all.length - 1 ? " and " : ", ", w]));
}

export function screenStory(
  lines: QueueLine[],
  schedules: ScheduleLine[],
  activity: Activity,
  now: number,
): { title: string; text: Words } {
  const backedUp = lines.filter((l) => l.backlog !== null);
  const missed = schedules.filter((s) => s.schedule.active && s.schedule.missed.length > 0);
  const [queue] = backedUp;
  const queues =
    backedUp.length === 0
      ? ""
      : backedUp.length === 1
        ? `${queue.name} is ${queue.backlog?.stuck ? "stuck" : "backed up"}`
        : `${InWords(backedUp.length)} queues are backed up`;
  const jobs =
    missed.length === 0
      ? ""
      : missed.length === 1
        ? `${queues ? "one job" : missed[0].name} didn’t run`
        : `${queues ? inWords(missed.length) : InWords(missed.length)} jobs didn’t run`;
  const title = [queues, jobs].filter(Boolean).join(", and ");
  if (title) return { title, text: whatIsWrong(backedUp, missed, now) };

  if (lines.length === 0 && schedules.length === 0) {
    return {
      title: "No queues or schedules",
      text: ["This database has no schedules, and nothing was queued in the last 30 days."],
    };
  }
  const active = schedules.filter((s) => s.schedule.active);
  const ran = active.some((s) => timesRan(s.schedule) > 0);
  const every = active.length === 1 ? "the schedule" : "every schedule";
  return {
    title:
      lines.length === 0
        ? ran
          ? `${capitalize(every)} ran`
          : "No schedule was due"
        : `Nothing is backed up${ran ? `, and ${every} ran` : ""}`,
    text: whatIsNotable(lines, active, activity, now),
  };
}

function whatIsWrong(backedUp: QueueLine[], missed: ScheduleLine[], now: number): Words {
  const text: Words = [];
  const say = (...words: Words) => text.push(...(text.length > 0 ? [" "] : []), ...words);

  const stuck = backedUp.filter((l) => l.backlog?.stuck);
  const cantStart = stuck.filter((l) => l.backlog?.reason.kind === "version").slice(0, 2);
  const notTaken = stuck.filter((l) => l.backlog?.reason.kind === "idle").slice(0, 3);
  const has: Words = cantStart.flatMap((l, i) => {
    const n = l.backlog?.count ?? 0;
    const what = i === 0 ? `${n === 1 ? "run" : "runs"} no worker can take` : "";
    return [...(i === 0 ? [] : [" and "]), link(l), ` has ${inWords(n)}${what ? ` ${what}` : ""}`];
  });
  const taking: Words = ["othing is taking the runs on ", ...names(notTaken.map(link))];
  if (has.length > 0 && notTaken.length > 0) say(...has, ", and n", ...taking, ".");
  else if (has.length > 0) say(...has, ".");
  else if (notTaken.length > 0) say("N", ...taking, ".");
  const others = stuck.length - cantStart.length - notTaken.length;
  if (others > 0) say(`${InWords(others)} more ${others === 1 ? "is" : "are"} stuck.`);

  const early = backedUp.filter((l) => !l.backlog?.stuck && !isBusy(l));
  const busy = backedUp.filter((l) => !l.backlog?.stuck && isBusy(l));
  if (busy.length > 0) {
    const shown = names(busy.slice(0, 3).map(link));
    const are = busy.length === 1 ? "is" : "are";
    if (busy.length > 3) say(`${InWords(busy.length)} ${stuck.length > 0 ? "others " : ""}are only busy.`);
    else say(...shown, ` ${are} ${stuck.length > 0 ? "only busy" : "busy, but moving"}.`);
  }
  if (early.length > 3) say(`${InWords(early.length)} more have runs waiting for a worker.`);
  else if (early.length > 0) {
    const [{ backlog }] = early;
    const runs = early.length > 1 ? "runs" : backlog?.count === 1 ? "a run" : `${inWords(backlog?.count ?? 0)} runs`;
    say(...names(early.map(link)), ` ${early.length > 1 ? "have" : "has"} ${runs} waiting for a worker.`);
  }

  if (missed.length > 3) {
    const last = Math.max(...missed.map((s) => s.schedule.missed.at(-1)?.[1] ?? 0));
    say(`Nothing ran for ${inWords(missed.length)} schedules when they were due, the last time ${atWhen(last, now)}.`);
  } else if (missed.length > 0) {
    const each = missed.map(({ schedule: s }): Words => {
      const times = timesMissed(s);
      const last = atWhen(s.missed.at(-1)?.[1] ?? now, now);
      return [
        { code: s.name, href: queuesHref({ schedule: s.name }) },
        times === 1 ? ` should have run ${last}` : ` missed ${count(times)} times, the last ${last}`,
      ];
    });
    say(...each.flatMap((w, i) => (i === 0 ? w : [i === each.length - 1 ? ", and " : ", ", ...w])), ".");
  }
  return text;
}

function whatIsNotable(lines: QueueLine[], active: ScheduleLine[], activity: Activity, now: number): Words {
  const text: Words = [];
  const [slowest] = lines.toSorted((a, b) => (b.past?.wait_max_ms ?? 0) - (a.past?.wait_max_ms ?? 0));
  if (slowest?.past?.wait_max_ms) {
    text.push(
      `The longest wait in ${IN_RANGE[activity.range]} was ${duration(slowest.past.wait_max_ms)}, on `,
      link(slowest),
      ".",
    );
  } else if (lines.length > 0) {
    text.push(`Nothing went through a queue in ${IN_RANGE[activity.range]}.`);
  }
  const [next] = active
    .map((s) => s.schedule)
    .filter((s) => s.next_ms !== null)
    .sort((a, b) => (a.next_ms ?? 0) - (b.next_ms ?? 0));
  if (next) {
    text.push(
      text.length > 0 ? " " : "",
      { code: next.name, href: queuesHref({ schedule: next.name }) },
      ` is due next, ${atWhen(next.next_ms ?? now, now)}.`,
    );
  }
  return text;
}

const perTime = (n: number, span: number) =>
  n >= span / HOUR ? `${count(Math.round((n * HOUR) / span))} an hour` : `${count(Math.round((n * DAY) / span))} a day`;

export function figures(lines: QueueLine[], schedules: ScheduleLine[], live: Live, activity: Activity): Figure[] {
  return [
    ...(lines.length > 0 ? queueFigures(lines, live, activity) : []),
    ...(schedules.length > 0 ? [scheduleFigure(schedules, activity)] : []),
  ];
}

function scheduleFigure(schedules: ScheduleLine[], activity: Activity): Figure {
  const all = schedules.map((s) => s.schedule);
  const ran = all.reduce((n, s) => n + timesRan(s), 0);
  const missed = all.filter((s) => s.active).reduce((n, s) => n + timesMissed(s), 0);
  const cut = all.some((s) => s.truncated_ms !== null);
  const due = ran + missed;
  return {
    label: "Scheduled runs",
    value: `${count(ran)}${cut ? "+" : ""}`,
    note:
      due === 0
        ? "None were due"
        : missed === 0
          ? "One each time it was due"
          : `${InWords(missed)} of ${count(due)} didn’t run`,
    trend: trend(activity.slices, (s) => s.scheduled),
  };
}

function queueFigures(lines: QueueLine[], live: Live, activity: Activity): Figure[] {
  const { slices, range } = activity;
  const busy = lines.filter((l) => l.waiting > 0).length;
  const queues = lines.length === 1 ? "queue" : "queues";
  const more = activity.truncated_ms === null ? "" : "+";
  return [
    {
      label: "Waiting now",
      value: count(live.enqueued),
      note: busy === 0 ? `across ${count(lines.length)} ${queues}` : `in ${count(busy)} of ${count(lines.length)} ${queues}`,
      trend: trend(slices, (s) => s.peak_waiting),
    },
    {
      label: "Usual wait",
      value: duration(activity.wait_p50_ms),
      note: activity.wait_p95_ms === null ? "Nothing has started" : `p95 is ${duration(activity.wait_p95_ms)}`,
      trend: trend(slices, (s) => s.wait_p95_ms),
    },
    {
      label: "Taken from queues",
      value: `${count(activity.taken)}${more}`,
      note:
        range === "1h" || activity.truncated_ms !== null || activity.taken === 0
          ? `in ${IN_RANGE[range]}`
          : perTime(activity.taken, activity.until_ms - activity.since_ms),
      trend: trend(slices, (s) => s.taken),
    },
  ];
}
