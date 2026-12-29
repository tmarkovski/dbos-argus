# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

`dbos-argus` is a self-hosted, open-source, read-only workflow viewer for DBOS Transact applications. It is a dev-focused companion for quickly inspecting workflow state in a running DBOS Postgres database; production workflow operations belong in DBOS Conductor. Argus opens a read-only async Postgres connection to the same database the DBOS app uses, and renders what's in `dbos.workflow_status` (and friends) in a SvelteKit UI. No app-side wiring, no agents, no separate Argus-owned schema.

See [README.md](./README.md) for the product framing and architecture diagram; see [docs/architecture.md](./docs/architecture.md) for invariants.

## Repo layout

Mixed-language monorepo: **pnpm workspaces** for JS/TS, **uv workspaces** for Python. No task-runner layer: the root `package.json` scripts fan out with `pnpm -r` for the JS side and direct `uv run` commands for Python; the dev stack is orchestrated by `scripts/dev.mjs` (concurrently).

| Path | Package | Role |
|---|---|---|
| `apps/console` | `console` (private) | SvelteKit web UI. Only client of the backend. |
| `packages/server` | `dbos-argus` (PyPI) | FastAPI backend. Reads the DBOS system tables directly. |
| `packages/ui` | `@dbos-argus/ui` | Svelte 5 component stubs consumed by the console. |
| `tests/sample-app` | `argus-sample-app` | DBOS dev fixture. Provides four CLI scripts (`argus-runner`, `argus-ops`, `argus-scheduler`, `argus-heartbeat-runner`) installed into the root `.venv` — runner hosts the example workflows, ops drives them (send/cancel/list), scheduler ticks the cron and enqueues heartbeats onto the `argus-heartbeats` queue, heartbeat-runner subscribes as a worker for that queue and executes them. Each runs under its own executor_id. Workspace member; root `uv sync` resolves `dbos` for the whole repo. |

## Common commands

First-time setup:

```bash
pnpm install
uv sync
```

Cross-language tasks (root scripts fan out to both toolchains):

```bash
pnpm run lint      # ruff + svelte-check + tsc across all workspaces
pnpm run test      # pytest + vitest across all workspaces
pnpm run build     # SvelteKit build + tsc --noEmit for libs
```

The root scripts run the same commands CI runs: `pnpm -r run <task>` for the JS workspaces plus direct `uv run ruff` / `uv run pytest` for the Python packages.

Targeted tasks:

```bash
pnpm --filter console dev              # SvelteKit dev on :4517
pnpm dev:server                        # FastAPI backend on :8090 (uvicorn --reload)
uv run pytest packages/server/tests    # all server tests
uv run ruff check packages/server      # python lint
uv run ruff format packages/server     # python format
```

Full dev stack in Docker (postgres + bundled argus):

```bash
docker compose up         # postgres + argus (FastAPI + built console SPA)
docker compose up -d      # detached
docker compose logs -f argus
```

Endpoints when up (single port):
- Console SPA: http://localhost:8090/
- API healthz: http://localhost:8090/healthz
- Postgres: localhost:5432 (user/pass/db = `argus/argus/argus`)

Pure frontend dev (HMR): `pnpm --filter console dev` starts Vite on :4517 (an uncommon port on purpose — 5000 collides with macOS AirPlay) and proxies `/healthz`, `/version` to a locally running server on :8090 (set `ARGUS_BACKEND_URL` to override).

Argus does not own a schema. It reads DBOS Transact's system tables (`dbos.workflow_status`, etc.) from the Postgres DB that the DBOS app also uses. No migrations to run.

The `/api/sql-diagnostics` endpoint diffs the live schema against `packages/server/dbos_argus/data/dbos_schema.json` — the *full* DBOS schema with each column tagged `"argus": true|false` (runtime filters to true). The CI watchdog `.github/workflows/dbos-schema-watch.yml` runs daily, regenerates against the latest DBOS, and opens an issue when anything changes. **When `main.py` starts reading a column that's currently `argus: false`, flip it to `true` in the JSON.** Full procedure in CONTRIBUTING.md → "Schema snapshot".

## Architecture invariants (enforce in code review)

1. **Argus is read-only.** The server only reads from DBOS Transact's `dbos.*` system tables. New features should stay on the read path unless the project scope explicitly changes.
2. **The console is a client of the Argus backend, never of Postgres directly.**
3. **No app-side SDK.** All UI actions are server-mediated. There is no `@dbos-argus/client` package and no WS-app-registry protocol.
4. **Realtime channels mirror REST shapes and go through `ArgusDB`.** Each channel in `packages/server/dbos_argus/realtime/channels/` lazy-imports a `fetch_*` helper from `main.py` (the same helper the REST route calls) so the two transports never drift. Snapshots and cursors run through `db.<method>()` — no raw SQL in channels — so SQLite + Postgres stay supported in lockstep.

## Stack notes that matter

- **Svelte 5 runes** (`$state`, `$props`, `$state.raw`) — *not* Svelte 4 stores. Component props are destructured from `$props()`.
- **Tailwind v4** via `@tailwindcss/vite` plugin — no `tailwind.config.js`. Styles are imported with `@import "tailwindcss";` in `apps/console/src/app.css`.
- **@xyflow/svelte** for workflow graphs; **elkjs** for layout (not dagre). Every other chart is SVG or HTML drawn by hand in the components; there is no chart library.
- **The server sends facts, the console words them.** Endpoints return counts, times and states. Headlines, the ranked list of what needs a look, and every sentence come from pure TypeScript modules in `apps/console/src/lib` (`attention.ts`, `queues.ts`, `*-story.ts`) with vitest tests beside them. They may only claim what DBOS records: not which workers listen to a queue, why a schedule didn't run, or who sent a message.
- **Hash routes.** Build links with `apps/console/src/lib/links.ts`, and read the path and params through `routeUrl(page.url)`. In-page `#id` anchors don't work; use `scrollIntoView`.
- **Realtime in components** goes through `useChannel<T>(channel, params)`. Numbers, durations and times are written by `lib/format.ts`, against the server's clock in `lib/clock.svelte.ts`.
- **SvelteKit adapter-static** with `fallback: 'index.html'` — the console builds to a static SPA and is served by FastAPI via a catch-all route in `packages/server/dbos_argus/main.py`. No Node process in production.
- **SQLAlchemy 2.x async** + asyncpg, reading directly from the DBOS system schema (`dbos.*`).

## Theming

The console has a palette of its own, and the shadcn preset only supplies the radius scale and the sans font. Two files:

- **`apps/console/src/app.css`** — hand-maintained, and the place to change a color. `:root` and `.dark` each hold one full set of tokens: surfaces (`--canvas`, `--panel`, `--sunk`), hairlines (`--line`, `--line-2`), text (`--ink`, `--ink-2`, `--ink-3`), marks for finished work (`--bar`, `--bar-2`, `--bar-3`, `--dot`), state (`--fail`, `--run`, `--warn`, each with a `-soft` surface), and `--brand`. `@theme inline` registers them as utilities (`bg-panel`, `text-ink-2`, `border-line`); charts read the variables directly (`fill="var(--bar)"`).
- **`apps/console/src/theme.css`** — generated from the preset. **Do not hand-edit.** `app.css` maps the names shadcn components use (`--background`, `--primary`, `--muted`, …) to its own tokens, so of this file only `--radius` and `--font-sans` still show.

Rules the screens follow:

- Hue means state: red failed, blue running, amber needs a look. Finished work is gray, and there is no green. Purple is the brand's: the logo, what is selected, and the focus ring.
- State never rests on color alone. It comes with a glyph (`Glyph.svelte`) or a word.
- Hairlines and space instead of boxes and shadows. `shadow-lift` is for what floats above the page: tooltips and sheets.
- Names, IDs and versions, anything that came out of the user's code, are set in Geist Mono with the `code` class.
- A token added to `:root` needs its dark value in `.dark`.

To swap to a new preset:

1. Pick a preset at https://ui.shadcn.com/create — the URL ends with `?preset=<code>`.
2. `pnpm --filter console theme:sync <code>` — regenerates `theme.css` and prints the font packages to install.
3. Update the `@fontsource-variable/<name>` `@import` in `app.css` to match the new `--font-sans`, and `pnpm --filter console add/remove` the corresponding fontsource packages. Headings use the sans font too, so skip the preset's heading font.
4. Verify with `pnpm run lint && pnpm run build`.

The script (`apps/console/scripts/sync-theme.sh`) decodes the preset, spawns a scratch Next.js project, runs `npx shadcn apply --preset <code> --only theme`, and copies the resulting `:root`/`.dark` blocks into `theme.css`. The scratch project exists because the React shadcn CLI requires a Next/Vite project structure that `shadcn-svelte`'s `components.json` doesn't satisfy.

## CI

Three GitHub Actions workflows:
- `.github/workflows/ci-python.yml` — uv + ruff + pytest for `packages/server` and the example.
- `.github/workflows/ci-node.yml` — pnpm -r lint/test/build for `apps/**` and the TS packages.
- `.github/workflows/release.yml` — fires on `v*` tags. Three sequenced jobs: `pypi` (OIDC trusted publishing) → `docker` (multi-arch push to `tmarkovski/dbos-argus`) → `release` (GitHub Release with CHANGELOG body). See **Releasing** in `CONTRIBUTING.md`.

## Releasing

Tag-driven. Bump `CHANGELOG.md` (move `[Unreleased]` → dated `[X.Y.Z]`), commit, then `git tag -m "vX.Y.Z" vX.Y.Z && git push origin vX.Y.Z`. Use `-m`: with `tag.gpgsign = true` (set globally in the maintainer's git config, not per-repo) tags become signed *annotated* tags and a bare `git tag vX.Y.Z` aborts with `fatal: no tag message?`. The `-m` form is harmless without that config, so prefer it unconditionally. Version comes from `hatch-vcs` reading the tag — nothing to bump in `pyproject.toml` or `__init__.py`. PyPI rejects re-uploading the same version, so each release must bump: the minor version when Argus needs a newer DBOS schema revision or breaks something people rely on, the patch version otherwise. Don't match DBOS's version numbers. See **Choosing the version number** in `CONTRIBUTING.md`.
