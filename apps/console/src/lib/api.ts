/**
 * Payload shapes of the endpoints and channels the screens read. Mirrors the
 * pydantic models in `packages/server/dbos_argus`; the comments there say what
 * each field means.
 *
 * `*_ms` is epoch milliseconds or a duration. The run detail endpoint, `*_at`,
 * sends ISO strings.
 */

export const RANGES = ["1h", "24h", "7d", "30d"] as const;
export type Range = (typeof RANGES)[number];

export type Usual = { runs: number; p50_ms: number; p95_ms: number };
export type Wait = { kind: "sleep" | "message"; until_ms: number };

// --- overview -----------------------------------------------------------------

export type RunStats = {
  started: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  active: number;
  restarted: number;
  duration_p50_ms: number | null;
  duration_p95_ms: number | null;
  wait_p95_ms: number | null;
};

export type NameStats = {
  name: string | null;
  stats: RunStats;
  last_started_ms: number;
  last_failed_ms: number | null;
  started_trend: number[];
  failed_trend: number[];
};

export type AppVersion = {
  version: string;
  application_name: string | null;
  deployed_ms: number | null;
  is_latest: boolean;
  started: number;
  failed: number;
  active: number;
};

export type FailureGroup = {
  workflow_name: string | null;
  status: string;
  error_type: string | null;
  message: string | null;
  count: number;
  first_ms: number;
  last_ms: number;
  last_workflow_id: string;
  trend: number[];
};

export type RunField = {
  names: (string | null)[];
  /** workflow id, index into `names`, status, created, duration or null while running */
  points: [string, number, string, number, number | null][];
  failure_sample: number;
  /** time bucket, duration row, index into `names`, how many runs */
  cells: [number, number, number, number][];
  cell_rows: number;
  cell_min_ms: number;
  cell_max_ms: number;
};

export type OverviewMessage = {
  topic: string | null;
  text: string | null;
  created_ms: number;
  workflow_id: string;
  name: string | null;
  label: string | null;
  status: string;
  completed_ms: number | null;
  rerun_id: string | null;
};

export type Overview = {
  range: Range;
  since_ms: number;
  until_ms: number;
  bucket_ms: number;
  current: RunStats;
  previous: RunStats;
  slices: RunStats[];
  buckets: { ts_ms: number; succeeded: number; failed: number; cancelled: number; active: number }[];
  names: NameStats[];
  versions: AppVersion[];
  runs: RunField;
  failures: FailureGroup[];
  failures_grouped: number;
  unread: OverviewMessage[];
};

// --- live ---------------------------------------------------------------------

export type LiveRun = {
  workflow_id: string;
  parent_workflow_id: string | null;
  name: string | null;
  label: string | null;
  status: string;
  queue_name: string | null;
  partition: string | null;
  version: string | null;
  user: string | null;
  created_ms: number;
  started_ms: number;
  deadline_ms: number | null;
  attempts: number;
  active_children: number;
  last_step: string | null;
  last_step_ms: number | null;
  wait: Wait | null;
  unread: number;
};

export type WaitingRun = {
  workflow_id: string;
  label: string | null;
  priority: number | null;
  created_ms: number;
  delay_until_ms: number | null;
};

export type WaitingGroup = {
  delayed: boolean;
  queue_name: string | null;
  partition: string | null;
  name: string | null;
  application_name: string | null;
  version: string | null;
  latest_version: string | null;
  count: number;
  oldest_ms: number;
  runs: WaitingRun[];
};

export type QueueLimits = {
  concurrency: number | null;
  worker_concurrency: number | null;
  rate_limit_max: number | null;
  rate_limit_period_sec: number | null;
  prioritized: boolean;
  partitioned: boolean;
  partition_concurrency: number | null;
  partition_worker_concurrency: number | null;
};

export type QueueState = {
  name: string;
  limits: QueueLimits | null;
  waiting: number;
  running: number;
  delayed: number;
  partitions: { key: string; waiting: number; running: number }[];
  last_started_ms: number | null;
  /** when a run was last started on each version, latest first */
  started_on: [version: string, ms: number][];
  usual_wait: Usual | null;
};

export type VersionUse = {
  version: string;
  application_name: string | null;
  deployed_ms: number | null;
  is_latest: boolean;
  last_started_ms: number | null;
};

export type Live = {
  running: number;
  suspended: number;
  enqueued: number;
  delayed: number;
  runs: LiveRun[];
  waiting: WaitingGroup[];
  queues: QueueState[];
  versions: VersionUse[];
  usual: Record<string, Usual>;
};

// --- queues and schedules -------------------------------------------------------

export type HeldSlot = {
  workflow_id: string;
  name: string | null;
  label: string | null;
  partition: string | null;
  started_ms: number;
  deadline_ms: number | null;
};

export type QueueActivity = {
  name: string;
  limits: QueueLimits | null;
  taken: number;
  /** when it could first have started, how long it then waited, index into `names` */
  runs: [number, number, number][];
  /** how long runs waited, shortest first: all of them, or enough to show the spread */
  waits: number[];
  wait_p50_ms: number | null;
  wait_p95_ms: number | null;
  wait_max_ms: number | null;
  slow: number;
  slow_first_ms: number | null;
  slow_last_ms: number | null;
  busiest_period: number | null;
  last_started_ms: number | null;
  last_used_ms: number | null;
  holding: HeldSlot[];
  sources: { kind: "schedule" | "workflow" | "app"; name: string | null; count: number }[];
};

/** Due times in a row: the first, the last, and how many. */
export type Stretch = [number, number, number];

export type ScheduledRun = {
  due_ms: number;
  workflow_id: string | null;
  status: string | null;
  duration_ms: number | null;
};

export type ScheduleActivity = {
  name: string;
  workflow_name: string;
  cron: string;
  words: string | null;
  time_zone: string | null;
  active: boolean;
  queue_name: string | null;
  automatic_backfill: boolean;
  /** Those too close together for a chart to tell apart are one stretch. */
  ran: Stretch[];
  failed: number[];
  by_hand: number[];
  missed: Stretch[];
  truncated_ms: number | null;
  upcoming: Stretch[];
  next_ms: number | null;
  recent: ScheduledRun[];
  usual_ms: number | null;
  history_runs: number;
  history_failed: number;
  last_failed_ms: number | null;
};

export type Activity = {
  range: Range;
  since_ms: number;
  until_ms: number;
  horizon_ms: number;
  truncated_ms: number | null;
  names: (string | null)[];
  wait_p50_ms: number | null;
  wait_p95_ms: number | null;
  taken: number;
  slices: {
    peak_waiting: number;
    wait_p95_ms: number | null;
    taken: number;
    scheduled: number;
  }[];
  queues: QueueActivity[];
  schedules: ScheduleActivity[];
  deploys: { version: string; deployed_ms: number; is_latest: boolean }[];
};

// --- runs ---------------------------------------------------------------------

/** queued, work, held up by a wait, failed, running; then left and width in percent */
export type Segment = ["q" | "k" | "h" | "f" | "r", number, number];

export type RunRow = {
  workflow_id: string;
  name: string | null;
  label: string | null;
  status: string;
  user: string | null;
  queue_name: string | null;
  partition: string | null;
  priority: number | null;
  version: string | null;
  application_name: string | null;
  created_ms: number;
  started_ms: number | null;
  completed_ms: number | null;
  delay_until_ms: number | null;
  deadline_ms: number | null;
  attempts: number;
  shape: Segment[];
  last_step: string | null;
  wait: Wait | null;
  outcome: string | null;
  error_type: string | null;
  unread: number;
  rerun_id: string | null;
  matched_message: string | null;
};

export type RunFold = {
  key: string;
  kind: "queued" | "delayed" | "failed" | "scheduled";
  name: string | null;
  count: number;
  queue_name: string | null;
  partitions: { key: string | null; count: number }[];
  schedule_name: string | null;
  versions: (string | null)[];
  latest_version: string | null;
  outcome: string | null;
  error_type: string | null;
  first_ms: number;
  last_ms: number;
  next_ms: number | null;
  times: number[];
  duration_p50_ms: number | null;
  failed: number;
  runs: RunRow[];
};

export type RunSection = { count: number; shown: number; runs: RunRow[]; folds: RunFold[] };

export type UnreadMessage = {
  message_id: string;
  topic: string | null;
  text: string | null;
  created_ms: number;
  run: RunRow;
};

export type RunList = {
  range: Range;
  since_ms: number;
  unfinished: RunSection;
  failed: RunSection;
  finished: RunSection;
  unread: UnreadMessage[];
  versions: string[];
  applications: string[];
  deploys: [string, number][];
  usual: Record<string, Usual>;
  searched_since_ms: number | null;
};

// --- one workflow -------------------------------------------------------------

export type PageRun = {
  workflow_id: string;
  status: string;
  version: string | null;
  created_ms: number;
  started_ms: number | null;
  completed_ms: number | null;
  queued_ms: number;
  work_ms: number;
  wait_ms: number;
  timed_out_ms: number | null;
  queued_for: string | null;
};

export type TypicalStep = {
  name: string;
  kind: "step" | "child" | "message" | "sleep";
  start_p50_ms: number;
  p50_ms: number;
  p95_ms: number;
  runs: number;
  failed: number;
};

export type FailedRun = {
  workflow_id: string;
  label: string | null;
  status: string;
  created_ms: number;
  duration_ms: number | null;
  stopped_at: string | null;
  error_type: string | null;
  message: string | null;
  rerun_id: string | null;
  rerun_status: string | null;
};

export type WorkflowPage = {
  name: string;
  range: Range;
  since_ms: number;
  until_ms: number;
  stats: RunStats;
  slices: RunStats[];
  timed_out: number;
  timed_out_trend: number[];
  wait_limit_ms: number | null;
  runs: PageRun[];
  steps: TypicalStep[];
  versions: AppVersion[];
  failures: FailedRun[];
  queue_name: string | null;
  schedules: string[];
  parents: string[];
};

// --- one run ------------------------------------------------------------------

export type RunStep = {
  workflow_id: string;
  function_id: number;
  function_name: string;
  has_output: boolean;
  has_error: boolean;
  child_workflow_id: string | null;
  started_at: string | null;
  completed_at: string | null;
  event_key: string | null;
  sleep_requested_ms: number | null;
  /** Whether a fork took it over instead of running it, times included. */
  copied: boolean;
  error_type: string | null;
  error_message: string | null;
};

/** A stretch of a run. Without an end it is still going on; without a step it is time
 * in the queue, or whatever the run has been doing since its last recorded step. */
export type Phase = {
  kind: "queued" | "work" | "failed" | "child" | "sleep" | "message" | "running";
  start_ms: number;
  end_ms: number | null;
  function_id: number | null;
};

export type FamilyRun = {
  workflow_id: string;
  parent_workflow_id: string | null;
  name: string | null;
  status: string | null;
  queue_name: string | null;
  executor_id: string | null;
  schedule_name: string | null;
  attributes: unknown;
  recovery_attempts: number | null;
  workflow_timeout_ms: number | null;
  deadline_at: string | null;
  delay_until: string | null;
  application_version: string | null;
  priority: number;
  deduplication_id: string | null;
  queue_partition_key: string | null;
  forked_from: string | null;
  authenticated_user: string | null;
  assumed_role: string | null;
  class_name: string | null;
  config_name: string | null;
  created_at: string;
  dispatched_at: string | null;
  started_at: string;
  updated_at: string;
  completed_at: string | null;
  depth: number;
  has_input: boolean;
  has_output: boolean;
  has_error: boolean;
  label: string | null;
  error_type: string | null;
  error_message: string | null;
  wait: Wait | null;
  phases: Phase[];
};

export type EventSet = {
  function_id: number;
  value: string;
  serialization: string | null;
  value_decoded: string | null;
  completed_at: string | null;
};

export type RunEvent = {
  workflow_id: string;
  key: string;
  value: string;
  serialization: string | null;
  value_decoded: string | null;
  history: EventSet[];
};

export type RunStream = { workflow_id: string; key: string; entries: number; closed: boolean };

export type RunMessage = {
  message_id: string;
  workflow_id: string;
  topic: string | null;
  text: string | null;
  value_decoded: string | null;
  created_at: string;
  consumed: boolean;
};

export type RunFork = {
  workflow_id: string;
  forked_from: string;
  status: string | null;
  created_at: string;
};

export type RunDetail = {
  workflow_id: string;
  parent_workflow_id: string | null;
  name: string | null;
  status: string | null;
  started_at: string;
  updated_at: string;
  completed_at: string | null;
  family: FamilyRun[];
  steps: RunStep[];
  events: RunEvent[];
  streams: RunStream[];
  forks: RunFork[];
  messages: RunMessage[];
  usual: Record<string, Usual>;
  latest_version: string | null;
};
