/** Payloads for tests: valid, empty, and changed from there. Not part of the app. */
import type {
  Activity,
  FailureGroup,
  Live,
  LiveRun,
  Overview,
  OverviewMessage,
  QueueLimits,
  QueueState,
  RunStats,
  ScheduleActivity,
  VersionUse,
  WaitingGroup,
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
  runs: [],
  missed: [],
  upcoming: [],
  next_ms: null,
  recent: [],
  usual_ms: null,
  history_runs: 0,
  history_failed: 0,
  last_failed_ms: null,
  ...s,
});

export const ran = (due_ms: number) => ({
  due_ms,
  workflow_id: `sched-${due_ms}`,
  status: "SUCCESS",
  duration_ms: SECOND,
});
