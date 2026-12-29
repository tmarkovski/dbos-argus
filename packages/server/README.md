# dbos-argus

**Self-hosted, read-only workflow viewer for [DBOS Transact](https://github.com/dbos-inc/dbos-transact-py).**

Argus is a web dashboard for the durable workflows your DBOS apps are already running. It opens a read-only connection to the same Postgres your DBOS app uses and renders the workflow state from `dbos.workflow_status` and friends. No agents, no app-side wiring, no schema of its own.

This is the PyPI package: a FastAPI backend with the SvelteKit console SPA bundled inside the wheel. One `uvx` away.

![The overview: what needs a look, and every run of the last 24 hours](https://raw.githubusercontent.com/tmarkovski/dbos-argus/main/docs/images/dashboard.png)

![One run on a timeline, with everything it started](https://raw.githubusercontent.com/tmarkovski/dbos-argus/main/docs/images/workflow-detail.png)

> For production workflow operations, use [DBOS Conductor](https://docs.dbos.dev/production/conductor) — the DBOS-supported management service for recovery, retention, alerting, and team controls. Argus is a dev-focused companion for inspecting workflow state.

## Quick start

Point at the same Postgres your DBOS app writes to. Open http://localhost:8090.

### `uvx` (no install)

```bash
uvx dbos-argus --db-url "postgresql://USER:PASS@localhost:5432/YOURDB"
```

### `pipx`

```bash
pipx install dbos-argus
dbos-argus --db-url "postgresql://USER:PASS@localhost:5432/YOURDB"
```

### Docker

```bash
docker run --rm -p 8090:8090 \
  -e ARGUS_DATABASE_URL="postgresql://USER:PASS@host.docker.internal:5432/YOURDB" \
  tmarkovski/dbos-argus:latest
```

A bare `postgresql://` URL is fine — Argus rewrites the scheme to `postgresql+asyncpg://` for you. For Azure Database for PostgreSQL hosts, `sslmode=require` is enabled by default.

## Which Argus version do I need?

The latest one, if your app runs on DBOS 3. Argus version numbers don't follow DBOS's: what counts is the schema revision that DBOS records in your database.

```bash
psql "$ARGUS_DATABASE_URL" -c 'SELECT version FROM dbos.dbos_migrations'
```

| Revision on Postgres | Revision on SQLite | DBOS | Use Argus |
|---|---|---|---|
| ≥ 109 | ≥ 109 | 3.0 or newer | latest |
| 41 – 108 | 36 – 108 | 2.25 or newer | `0.0.40` |
| 36 – 40 | 33 – 35 | 2.23 or newer | `0.0.28` |
| < 36 | < 33 | older | `0.0.27` |

If your database is too old for the Argus you started, the connection panel in the console (**Live**, at the top right) says so and names the version to install.

From `0.1.0` on, only a new minor version can ask for a newer database, so `dbos-argus~=0.1.0` or the Docker tag `:0.1` is safe to pin.

## Configuration

| | Purpose |
|---|---|
| `--db-url` / `ARGUS_DATABASE_URL` | Postgres URL your DBOS app writes to |
| `ARGUS_CORS_ORIGINS` | Comma-separated allowed origins (only when serving the console from a different host than the API) |

`dbos-argus --help` for the full flag list.

## More

Full project docs, CHANGELOG, contributing guide, and the source for the SvelteKit console all live in the monorepo: [github.com/tmarkovski/dbos-argus](https://github.com/tmarkovski/dbos-argus).

MIT licensed. Not affiliated with DBOS Inc.
