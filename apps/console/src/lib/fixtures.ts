/** Payloads for tests: valid, empty, and changed from there. Not part of the app. */
import type {
  Activity,
  AppVersion,
  FailedRun,
  FailureGroup,
  FamilyRun,
  Live,
  LiveRun,
  Overview,
  OverviewMessage,
  PageRun,
  Phase,
  QueueActivity,
  QueueLimits,
  QueueState,
  RunDetail,
  RunEvent,
  RunFold,
  RunMessage,
  RunRow,
  RunSection,
  RunStats,
  RunStep,
  ScheduleActivity,
  ScheduledRun,
  Stretch,
  TypicalStep,
  VersionUse,
  WaitingGroup,
  WorkflowPage,
} from "./api";

/** Mon 28 Dec 2026, 14:36:18 wherever the tests run. */
export const NOW = new Date(2026, 11, 28, 14, 36, 18).getTime();
export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;

export const stats = (s: Partial<RunStats> = {}): RunStats => ({
  started: 0,
  succeeded: 0,
  failed: 0,
  cancelled: 0,
  active: 0,
  restarted: 0,
  duration_p50_ms: null,
  duration_p95_ms: null,
  wait_p95_ms: null,
  ...s,
});

export const overview = (o: Partial<Overview> = {}): Overview => ({
  range: "24h",
  since_ms: NOW - 24 * HOUR,
  until_ms: NOW,
  bucket_ms: 30 * MINUTE,
  current: stats(),
  previous: stats(),
  slices: Array.from({ length: 12 }, () => stats()),
  buckets: Array.from({ length: 48 }, (_, i) => ({
    ts_ms: NOW - 24 * HOUR + i * 30 * MINUTE,
    succeeded: 0,
    failed: 0,
    cancelled: 0,
    active: 0,
  })),
  names: [],
  versions: [],
  runs: {
    names: [],
    points: [],
    failure_sample: 1,
    cells: [],
    cell_rows: 34,
    cell_min_ms: 200,
    cell_max_ms: 130_000_000,
  },
  failures: [],
  failures_grouped: 0,
  unread: [],
  ...o,
});

export const failure = (f: Partial<FailureGroup> = {}): FailureGroup => ({
  workflow_name: "charge_card",
  status: "ERROR",
  error_type: "ValueError",
  message: "card declined",
  count: 1,
  first_ms: NOW - 8 * HOUR,
  last_ms: NOW - 8 * HOUR,
  last_workflow_id: "run-1",
  trend: Array.from({ length: 12 }, () => 0),
  ...f,
});

export const unread = (m: Partial<OverviewMessage> = {}): OverviewMessage => ({
  topic: null,
  text: "hello",
  created_ms: NOW - HOUR,
  workflow_id: "order-1",
  name: "fulfill_order",
  label: null,
  status: "ERROR",
  completed_ms: NOW - 2 * HOUR,
  rerun_id: null,
  ...m,
});

export const live = (l: Partial<Live> = {}): Live => ({
  running: 0,
  suspended: 0,
  enqueued: 0,
  delayed: 0,
  runs: [],
  waiting: [],
  queues: [],
  versions: [],
  usual: {},
  ...l,
});

export const liveRun = (r: Partial<LiveRun> = {}): LiveRun => ({
  workflow_id: "run-1",
  parent_workflow_id: null,
  name: "fulfill_order",
  label: null,
  status: "PENDING",
  queue_name: null,
  partition: null,
  version: "1.45.0",
  user: null,
  created_ms: NOW - MINUTE,
  started_ms: NOW - MINUTE,
  deadline_ms: null,
  attempts: 1,
  active_children: 0,
  last_step: null,
  last_step_ms: null,
  wait: null,
  unread: 0,
  ...r,
});

export const limits = (l: Partial<QueueLimits> = {}): QueueLimits => ({
  concurrency: null,
  worker_concurrency: null,
  rate_limit_max: null,
  rate_limit_period_sec: null,
  prioritized: false,
  partitioned: false,
  partition_concurrency: null,
  partition_worker_concurrency: null,
  ...l,
});

export const queue = (q: Partial<QueueState> = {}): QueueState => ({
  name: "billing",
  limits: limits({ concurrency: 5 }),
  waiting: 0,
  running: 0,
  delayed: 0,
  partitions: [],
  last_started_ms: NOW - 2 * HOUR,
  started_on: [],
  usual_wait: { runs: 100, p50_ms: 400, p95_ms: 2_000 },
  ...q,
});

export const waiting = (g: Partial<WaitingGroup> = {}): WaitingGroup => {
  const count = g.count ?? 1;
  const oldest_ms = g.oldest_ms ?? NOW - HOUR;
  return {
    delayed: false,
    queue_name: "billing",
    partition: null,
    name: "run_billing_cycle",
    application_name: "storefront",
    version: "1.45.0",
    latest_version: "1.45.0",
    count,
    oldest_ms,
    runs: Array.from({ length: count }, (_, i) => ({
      workflow_id: `queued-${i}`,
      label: null,
      priority: 0,
      created_ms: oldest_ms + i * SECOND,
      delay_until_ms: null,
    })),
    ...g,
  };
};

export const version = (v: Partial<VersionUse> = {}): VersionUse => ({
  version: "1.45.0",
  application_name: "storefront",
  deployed_ms: NOW - 5 * HOUR,
  is_latest: true,
  last_started_ms: NOW - SECOND,
  ...v,
});

export const activity = (a: Partial<Activity> = {}): Activity => ({
  range: "24h",
  since_ms: NOW - 24 * HOUR,
  until_ms: NOW,
  horizon_ms: 6 * HOUR,
  truncated_ms: null,
  names: [],
  wait_p50_ms: null,
  wait_p95_ms: null,
  taken: 0,
  slices: [],
  queues: [],
  schedules: [],
  deploys: [],
  ...a,
});

export const schedule = (s: Partial<ScheduleActivity> = {}): ScheduleActivity => ({
  name: "nightly-report",
  workflow_name: "generate_daily_report",
  cron: "0 2 * * *",
  words: "Every day at 02:00",
  time_zone: null,
  active: true,
  queue_name: null,
  automatic_backfill: false,
  ran: [],
  failed: [],
  by_hand: [],
  missed: [],
  truncated_ms: null,
  upcoming: [],
  next_ms: null,
  recent: [],
  usual_ms: null,
  history_runs: 0,
  history_failed: 0,
  last_failed_ms: null,
  ...s,
});

/** One due time, or `count` of them up to `last`. */
export const due = (first: number, last = first, count = 1): Stretch => [first, last, count];

export const scheduled = (due_ms: number, r: Partial<ScheduledRun> = {}): ScheduledRun => ({
  due_ms,
  workflow_id: `sched-${due_ms}`,
  status: "SUCCESS",
  duration_ms: SECOND,
  ...r,
});

export const queueActivity = (q: Partial<QueueActivity> = {}): QueueActivity => ({
  name: "billing",
  limits: null,
  taken: 0,
  runs: [],
  waits: [],
  wait_p50_ms: null,
  wait_p95_ms: null,
  wait_max_ms: null,
  slow: 0,
  slow_first_ms: null,
  slow_last_ms: null,
  busiest_period: null,
  last_started_ms: null,
  last_used_ms: null,
  holding: [],
  sources: [],
  ...q,
});

export const row = (r: Partial<RunRow> = {}): RunRow => ({
  workflow_id: "run-1",
  name: "fulfill_order",
  label: '"ord-1"',
  status: "SUCCESS",
  user: null,
  queue_name: null,
  partition: null,
  priority: 0,
  version: "1.45.0",
  application_name: null,
  created_ms: NOW - HOUR,
  started_ms: NOW - HOUR,
  completed_ms: NOW - HOUR + 5 * SECOND,
  delay_until_ms: null,
  deadline_ms: null,
  attempts: 1,
  shape: [],
  last_step: null,
  wait: null,
  outcome: null,
  error_type: null,
  unread: 0,
  rerun_id: null,
  matched_message: null,
  ...r,
});

export const fold = (f: Partial<RunFold> = {}): RunFold => ({
  key: "fold-1",
  kind: "queued",
  name: "sync",
  count: 2,
  queue_name: "crm",
  partitions: [],
  schedule_name: null,
  versions: ["1.45.0"],
  latest_version: "1.45.0",
  outcome: null,
  error_type: null,
  first_ms: NOW - HOUR,
  last_ms: NOW - MINUTE,
  next_ms: null,
  times: [],
  duration_p50_ms: null,
  failed: 0,
  runs: [],
  ...f,
});

export const section = (s: Partial<RunSection> = {}): RunSection => ({
  count: 0,
  shown: 0,
  runs: [],
  folds: [],
  ...s,
});

// --- one run and its family ----------------------------------------------------------

/** When the first run of a family was queued. */
export const START = NOW - HOUR;
/** Seconds after that, as the server writes it. */
export const at = (seconds: number) => new Date(START + seconds * SECOND).toISOString();

export type Sketch = {
  name?: string;
  parent?: string;
  /** When it was queued, picked up, and over. */
  at: [queued: number, began: number | null, ended: number | null];
  status?: string;
  steps?: [name: string, from: number, to: number, more?: Partial<RunStep>][];
  more?: Partial<FamilyRun>;
};

/** Runs by ID with their times in seconds after `START`, and with the phases the server
 * would read from their steps. */
export function family(sketches: Record<string, Sketch>, more: Partial<RunDetail> = {}): RunDetail {
  const ids = Object.keys(sketches);
  const runs = ids.map((id) => familyRun(id, sketches[id]));
  const [first] = runs;
  return {
    workflow_id: first.workflow_id,
    parent_workflow_id: null,
    name: first.name,
    status: first.status,
    started_at: first.started_at,
    updated_at: first.updated_at,
    completed_at: first.completed_at,
    family: runs,
    steps: ids.flatMap((id) => stepsOf(id, sketches[id])),
    events: [],
    streams: [],
    forks: [],
    messages: [],
    usual: {},
    latest_version: "1.45.0",
    ...more,
  };
}

function familyRun(id: string, sketch: Sketch): FamilyRun {
  const [queued, began, ended] = sketch.at;
  const status = sketch.status ?? (ended !== null ? "SUCCESS" : began === null ? "ENQUEUED" : "PENDING");
  return {
    workflow_id: id,
    parent_workflow_id: sketch.parent ?? null,
    name: sketch.name ?? id,
    status,
    queue_name: null,
    executor_id: null,
    schedule_name: null,
    attributes: null,
    recovery_attempts: began === null ? 0 : 1,
    workflow_timeout_ms: null,
    deadline_at: null,
    delay_until: null,
    application_version: "1.45.0",
    priority: 0,
    deduplication_id: null,
    queue_partition_key: null,
    forked_from: null,
    authenticated_user: null,
    assumed_role: null,
    class_name: null,
    config_name: null,
    created_at: at(queued),
    dispatched_at: began === null ? null : at(began),
    started_at: at(began ?? queued),
    updated_at: at(ended ?? began ?? queued),
    completed_at: ended === null ? null : at(ended),
    depth: sketch.parent ? 1 : 0,
    has_input: true,
    has_output: status === "SUCCESS",
    has_error: status === "ERROR",
    label: null,
    error_type: null,
    error_message: null,
    wait: null,
    phases: phasesOf(sketch),
    ...sketch.more,
  };
}

const stepsOf = (id: string, { steps = [] }: Sketch): RunStep[] =>
  steps.map(([function_name, from, to, more], i) => ({
    workflow_id: id,
    function_id: i + 1,
    function_name,
    has_output: true,
    has_error: false,
    child_workflow_id: null,
    started_at: at(from),
    completed_at: at(to),
    event_key: null,
    sleep_requested_ms: null,
    copied: false,
    error_type: null,
    error_message: null,
    ...more,
  }));

const WAITS: Record<string, Phase["kind"]> = {
  "DBOS.sleep": "sleep",
  "DBOS.recv": "message",
  "DBOS.getEvent": "message",
  "DBOS.getResult": "child",
};

function phasesOf({ at: [queued, began, ended], status, steps = [], more = {} }: Sketch): Phase[] {
  const ms = (seconds: number | null) => (seconds === null ? null : START + seconds * SECOND);
  const phase = (kind: Phase["kind"], from: number, to: number | null, function_id: number | null = null) =>
    ({ kind, start_ms: ms(from) as number, end_ms: ms(to), function_id }) satisfies Phase;
  const out: Phase[] = [];
  if (began === null || began > queued) out.push(phase("queued", queued, began));
  if (began === null) return out;
  let last = began;
  steps.forEach(([name, from, to, step], i) => {
    if (step?.copied) return;
    const kind = step?.has_error ? "failed" : (WAITS[name] ?? "work");
    out.push(phase(kind, from, to, step?.function_id ?? i + 1));
    last = to;
  });
  if (ended === null) out.push(phase(more.wait?.kind ?? "running", last, null));
  else if (steps.length === 0) out.push(phase(status === "ERROR" ? "failed" : "work", began, ended));
  return out;
}

export const event = (workflow_id: string, key: string, sets: [seconds: number, value: unknown][]): RunEvent => {
  const history = sets.map(([seconds, value], i) => ({
    function_id: 100 + i,
    value: JSON.stringify(value),
    serialization: null,
    value_decoded: JSON.stringify(value),
    completed_at: at(seconds),
  }));
  const { value, serialization, value_decoded } = history[history.length - 1];
  return { workflow_id, key, value, serialization, value_decoded, history };
};

export const message = (workflow_id: string, m: Partial<RunMessage> = {}): RunMessage => ({
  message_id: "message-1",
  workflow_id,
  topic: null,
  text: '"hello"',
  value_decoded: '"hello"',
  created_at: at(0),
  consumed: false,
  ...m,
});

// --- the page of one workflow --------------------------------------------------------

/** A run that was created `ago` ms before NOW and is over. */
export const pageRun = (ago: number, r: Partial<PageRun> = {}): PageRun => {
  const { queued_ms = 0, work_ms = SECOND, wait_ms = 0 } = r;
  const created_ms = NOW - ago;
  return {
    workflow_id: `run-${ago}`,
    status: "SUCCESS",
    version: "1.0.0",
    created_ms,
    started_ms: created_ms + queued_ms,
    completed_ms: created_ms + queued_ms + work_ms + wait_ms,
    queued_ms,
    work_ms,
    wait_ms,
    timed_out_ms: null,
    queued_for: null,
    ...r,
  };
};

export const typical = (name: string, s: Partial<TypicalStep> = {}): TypicalStep => ({
  name,
  kind: "step",
  start_p50_ms: 0,
  p50_ms: 100,
  p95_ms: 200,
  runs: 10,
  failed: 0,
  ...s,
});

export const failedRun = (f: Partial<FailedRun> = {}): FailedRun => ({
  workflow_id: "failed-1",
  label: null,
  status: "ERROR",
  created_ms: NOW - HOUR,
  duration_ms: SECOND,
  stopped_at: "pay",
  error_type: "Declined",
  message: "card declined",
  rerun_id: null,
  rerun_status: null,
  ...f,
});

export const appVersion = (v: Partial<AppVersion> = {}): AppVersion => ({
  version: "1.0.0",
  application_name: "shop",
  deployed_ms: NOW - 48 * HOUR,
  is_latest: true,
  started: 0,
  failed: 0,
  active: 0,
  ...v,
});

/** With the counts its runs add up to. */
export const workflowPage = (p: Partial<WorkflowPage> = {}): WorkflowPage => {
  const runs = [...(p.runs ?? [])].sort((a, b) => a.created_ms - b.created_ms);
  const since_ms = p.since_ms ?? NOW - 24 * HOUR;
  const counted = runs.filter((r) => r.created_ms >= since_ms);
  const n = (...statuses: string[]) => counted.filter((r) => statuses.includes(r.status)).length;
  const active = n("PENDING", "ENQUEUED", "DELAYED");
  const failed = n("ERROR", "MAX_RECOVERY_ATTEMPTS_EXCEEDED");
  return {
    name: "order",
    range: "24h",
    since_ms,
    until_ms: NOW,
    stats: stats({
      started: counted.length,
      succeeded: n("SUCCESS"),
      cancelled: n("CANCELLED"),
      failed,
      active,
      duration_p50_ms: n("SUCCESS") > 0 ? 45_000 : null,
      duration_p95_ms: n("SUCCESS") > 0 ? 95_000 : null,
    }),
    slices: Array.from({ length: 12 }, () => stats()),
    timed_out: counted.filter((r) => r.timed_out_ms !== null).length,
    timed_out_trend: Array.from({ length: 12 }, () => 0),
    wait_limit_ms: null,
    steps: [],
    versions: [appVersion()],
    failures: [],
    queue_name: null,
    schedules: [],
    parents: [],
    ...p,
    runs,
  };
};
