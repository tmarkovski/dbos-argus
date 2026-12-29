# Architecture

This is a stub. The authoritative architecture overview lives in the project [README](../README.md#how-it-works).

## Components

- **DBOS application** (customer code) — a Python or TypeScript service using `dbos-transact`. Writes its workflow state to a Postgres database. Argus does not touch the application process at all.
- **Postgres** — the same database the DBOS application uses. Argus opens its own read-only async connection and queries the `dbos.*` system schema (or the schema named by `ARGUS_DBOS_SYSTEM_SCHEMA`, for apps that customize DBOS's `dbos_system_schema`).
- **Argus backend** (`packages/server`) — FastAPI service. Reads `dbos.workflow_status` and related tables; serves the read API consumed by the console.
- **Argus console** (`apps/console`) — SvelteKit UI built as a static SPA and served by the FastAPI process on the same port. The only client of the Argus backend.

## Invariants

1. Argus is a separate process. It does not run inside the DBOS application and the application does not need to know Argus exists.
2. Argus reads only from the `dbos.*` system schema. It does not own a schema, run migrations, or write to user tables.
3. The console communicates only with the Argus backend over HTTP and WebSocket. There is no client-side SDK or app-side connection protocol.

## Who works out what

The server sends facts: counts, times, statuses, and what a run is waiting for. The console decides what they add up to. Headlines, the ranked list of what needs a look, and every sentence on screen come from plain TypeScript modules in `apps/console/src/lib` (`attention.ts`, `queues.ts`, and the `*-story.ts` files), each with tests beside it.

Those modules only claim what DBOS records. It doesn't store which workers listen to a queue, why a schedule didn't run, or who sent a message, so the console says what it can see and suggests what to check.

Each screen puts together one to three payloads. Each payload has a REST route and a realtime channel of the same shape:

| Payload | Route | Holds |
|---|---|---|
| `overview` | `/api/overview?range=` | How a window of time went: totals, runs, failures grouped by error, versions, unread messages |
| `live` | `/api/live` | What is running or waiting right now, and the limits of each queue |
| `activity` | `/api/activity?range=` | How long queued runs waited, and when each schedule ran, didn't run, and is due |
| `runs` | `/api/runs` | Runs that nothing else started, searched and filtered |
| `workflow` | `/api/workflows/{id}` | One run with everything it started. Inputs, results, and streams load on demand |
| `workflow-page` | `/api/workflow-names/{name}?range=` | How the runs of one workflow did |

The older list routes (`/api/workflows`, `/api/stats`, `/api/stats/timeseries`, `/api/queues`, `/api/schedules`, `/api/notifications`) and their channels still work, but the console no longer calls them.

What a run was doing at a given moment isn't recorded either. DBOS stores steps, and `phases.py` reads the time spent queued, working, and waiting off them. Everything that draws a run goes through it. A run forked from a later step begins with copies of the steps before it, along with the times they had in the original. Those are marked `copied` and count for nothing the fork did itself.

## Realtime layer

Live updates flow over a single multiplexed WebSocket at `/ws`. The console keeps one connection open and rides it for every page; subscriptions are tagged by client-assigned `sub_id`. Server-side pollers replace the per-page `setInterval` fetches that the console used to issue.

- **Channels** (`packages/server/dbos_argus/realtime/channels/`): one class per channel. `BroadcastChannel` (no params, single shared poller) covers `health` and `live`, along with the older `stats`, `queues`, and `schedules`. `KeyedChannel` (one poller per distinct params hash, refcounted) covers `workflow`, along with the older `workflows`, `notifications`, and `stats.timeseries`. `SampledChannel` is a `KeyedChannel` for snapshots that scan a whole time range (`overview`, `activity`, `runs`, `workflow-page`): it looks at the database once per refresh period, which grows with the range from seconds to a minute.
- **Cursor gate**: each tick runs a cheap "did anything change?" query (e.g. `(max(updated_at), count(*))`); the heavier snapshot only re-runs when the cursor advances. Pollers shut down automatically when their last subscriber disconnects.
- **Wire protocol**: client sends `{type: "subscribe" | "unsubscribe" | "update_params" | "ping", sub_id, channel?, params?}`; server replies with `snapshot`, `update`, `error`, `ack`, or `pong`. `update_params` re-keys an existing subscription on the server without churning the client UI.
- **Payloads**: each channel emits the same JSON shape as its REST counterpart (`/api/overview`, `/api/workflows/{id}`, `/api/runs`, etc). REST routes remain authoritative for curl/debug — the WS layer is purely additive.
- **Frontend**: `apps/console/src/lib/realtime/` provides a singleton `RealtimeClient` (lazy connect, exponential backoff, sub replay on reconnect, heartbeat ping/pong) and `useChannel<T>(channel, params)`, which keeps a component subscribed for as long as it is mounted and follows its params as they change.

## Future topics (not yet documented)

- Authentication and RBAC.
- Deployment notes for shared dev/internal use.
