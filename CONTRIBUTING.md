# Contributing to Argus

Thanks for your interest in the project. Argus is pre-alpha — everything moves fast and breaks fast. If you're planning anything non-trivial, file an issue or start a Discussion first so we can coordinate.

## Development setup

You need:

- Node.js 20 or newer
- pnpm 9 or newer (`npm i -g pnpm`)
- Python 3.12 or newer
- [uv](https://docs.astral.sh/uv/) (`curl -LsSf https://astral.sh/uv/install.sh | sh`)
- Docker + Docker Compose (for the full dev stack)

Clone and install:

```bash
git clone https://github.com/tmarkovski/dbos-argus.git
cd dbos-argus
pnpm install
uv sync
uvx pre-commit install   # auto-runs ruff (lint + format) on staged files
```

Bring up the full dev stack (Postgres + server + console):

```bash
docker compose up
```

- Console: http://localhost:4517
- Server healthz: http://localhost:8090/healthz
- Postgres: localhost:5432 (user `argus`, password `argus`, db `argus`)

## Workspace layout

- `apps/console` — SvelteKit web UI
- `packages/server` — FastAPI backend (`dbos-argus` on PyPI)
- `packages/ui` — reusable Svelte 5 components (`@dbos-argus/ui`)
- `tests/sample-app` — standalone DBOS app run manually to seed workflow data into your local Postgres so the viewer has something to render

## Common commands

```bash
pnpm run lint     # ruff + svelte-check + tsc across all packages
pnpm run test     # vitest + pytest across all packages
pnpm run build    # console + libs
pnpm run dev      # full dev stack: Postgres, server, console, sample app
```

Python-only commands run through `uv`:

```bash
uv run ruff check packages/server
uv run pytest packages/server
```

The integration suite under `packages/server/tests/integration/` runs against a SQLite tempfile by default. Set `ARGUS_TEST_DATABASE_URL` to a Postgres URL to run it there instead, and add `ARGUS_DBOS_SYSTEM_SCHEMA=<name>` to migrate and seed a non-default DBOS system schema. CI runs all three combinations. Note that the fixture drops and recreates the schema it tests against, so point it at a disposable database.

## Code style

- Python: `ruff` for both format and lint. Run `uv run ruff format` before pushing.
- TypeScript / Svelte: `prettier` + the SvelteKit project config. Run `pnpm run lint`.
- Commit messages: imperative mood ("add", "fix", "refactor"), scoped where helpful (`server:`, `console:`, `ui:`).

## Schema snapshot (`dbos_schema.json`)

The `/api/sql-diagnostics` endpoint compares the live `dbos.*` schema against a checked-in snapshot at `packages/server/dbos_argus/data/dbos_schema.json`. The snapshot is the **full DBOS Postgres schema** — every table and column DBOS ships — with each column tagged `"argus": true|false` indicating whether the Argus backend actively reads it. At runtime the diagnostics filter to `argus: true` columns; the watchdog uses the unfiltered snapshot.

The generic dump/diff machinery (`schema_dump.py`, `schema_diff.py`) has no DBOS-specific knowledge.

**The CI watchdog regenerates this for you.** `.github/workflows/dbos-schema-watch.yml` runs daily, pulls the latest DBOS from PyPI, bootstraps its schema in a Postgres service container, and opens an issue if anything changed. The issue body bundles a regenerated `dbos_schema.json` you can paste in. There's no PR creation — when the breakage section is non-empty you'll typically need code edits in `packages/server/dbos_argus/main.py` too, so the issue is the right human checkpoint.

**Manual regeneration** (if you can't wait for the cron, or want to verify locally):

```bash
# Stand up a fresh DBOS DB and bootstrap the schema:
docker compose up -d postgres
uv run --with dbos --with psycopg2-binary --with sqlalchemy \
  python scripts/dbos_schema_bootstrap.py 'postgres://argus:argus@localhost:5432/argus'

# Compare against the checked-in snapshot. Exit code 1 means drift.
uv run --with asyncpg --with sqlalchemy \
  python scripts/dbos_schema_compare.py \
    --db-url 'postgresql+asyncpg://argus:argus@localhost:5432/argus' \
    --new-dbos-version "$(uv run python -c 'import importlib.metadata as m; print(m.version("dbos"))')" \
    --report-file /tmp/report.md \
    --regenerated-file /tmp/regenerated.json
```

**When you adopt a new DBOS column** (flipping `argus: true` and adding a query in `main.py`), bump it in the snapshot directly. The watchdog only carries flags forward — it never sets `argus: true`.

### Bumping the compatibility floor

Adopting a column that arrived in a newer DBOS migration raises the minimum DBOS schema revision Argus can read, so `packages/server/dbos_argus/compat.py` needs a matching edit. That file maps `dbos.dbos_migrations.version` (DBOS' own migration counter) to the newest Argus release that works against it — it's what tells a user on an older DBOS to `pip install 'dbos-argus==0.0.28'` instead of hitting an opaque "column does not exist".

1. Find the migration ordinal that introduces the column, **per dialect** (the two lists diverge, so the numbers differ):

   ```bash
   uv run python -c '
   from dbos import _migration as m
   col = "schedule_name"   # the column you just adopted
   for label, lst in (("postgres", m.get_dbos_migrations("dbos", True, False)), ("sqlite", m.sqlite_migrations)):
       hits = [i for i, s in enumerate(lst, 1) if f"ADD COLUMN IF NOT EXISTS \"{col}\"" in s or f"ADD COLUMN \"{col}\"" in s]
       print(label, hits)'
   ```

2. In `compat.py`, set the previously-final `CompatStep`'s `max_argus_version` to the last released Argus version (the newest one that still works *without* the new column), then append a new step with the ordinals from step 1, the DBOS version that shipped them, and the column in `requires`.
3. Add the new row to the table under "Which Argus version do I need?", in both `README.md` and `packages/server/README.md` (the PyPI page).
4. `uv run pytest packages/server/tests/test_compat.py`. `test_declared_sqlite_floor_is_exact` replays DBOS' real SQLite migrations and fails if the declared floor is either too low (a column isn't there yet) or higher than necessary, so a forgotten or mistyped bump is caught here rather than by a user.
5. Release it as a new minor version. See [Choosing the version number](#choosing-the-version-number).

## Releasing

Releases are tag-driven — pushing a `v*` tag fires `.github/workflows/release.yml`, which publishes to PyPI, builds and pushes the multi-arch Docker image, and creates the GitHub Release.

```bash
# 1. Choose X.Y.Z (see below), move the [Unreleased] entries in CHANGELOG.md into
#    a new `## [X.Y.Z] - YYYY-MM-DD` section, and add the link reference at the bottom.
#    Keep the "Tested against DBOS …" line — it should match the
#    meta.dbos_version in packages/server/dbos_argus/data/dbos_schema.json.
#    Re-add a fresh "Tested against DBOS …" line at the top of [Unreleased].
# 2. Commit and push.
git commit -am "release vX.Y.Z"
git push

# 3. Tag and push the tag. The pipeline takes it from here.
#    `-m` makes this an annotated tag, which a bare `git tag vX.Y.Z` is not.
#    Required if you have `tag.gpgsign = true` (that config turns tags into
#    signed annotated tags, and git then aborts with "fatal: no tag message?").
#    Harmless otherwise, so this form works either way.
git tag -m "vX.Y.Z" vX.Y.Z
git push origin vX.Y.Z
```

The workflow has four sequenced jobs:

1. **`pypi`** — `scripts/build-pypi.sh` builds the wheel (with the SvelteKit SPA bundled at `dbos_argus/_console/`); `uv publish` uploads via OIDC trusted publishing to the `pypi` GitHub environment.
2. **`docker-build`** — matrix job that runs in parallel on a native amd64 runner (`ubuntu-latest`) and a native arm64 runner (`ubuntu-24.04-arm`). Each builds the Dockerfile for its single platform and pushes by digest only. Native runners avoid the QEMU emulation tax (arm64 builds were ~10x slower than amd64 under emulation).
3. **`docker-manifest`** — depends on `docker-build`. Downloads the per-arch digests, runs `docker buildx imagetools create` to assemble the multi-arch manifest, and applies the user-facing tags (`:X.Y.Z`, `:X.Y`, `:X`, `:latest` stable-only, `:sha-<short>`).
4. **`release`** — depends on `pypi` and `docker-manifest`. Creates the GitHub Release with the matching CHANGELOG section as body (auto-generated commit list as fallback).

### Choosing the version number

Argus has version numbers of its own, starting to mean something with `0.1.0`:

| Bump | When |
|---|---|
| Minor, `0.1.x` → `0.2.0` | Argus needs a newer DBOS schema revision (a new step in `compat.py`), or something people rely on breaks: a CLI flag or environment variable, a REST route or the shape of its response, a console address that no longer leads anywhere, or a Python version. |
| Patch, `0.1.0` → `0.1.1` | Everything else: fixes, new screens and endpoints, and a schema snapshot regenerated for a newer DBOS that Argus reads the same way. |

So `dbos-argus~=0.1.0`, or the Docker tag `:0.1`, keeps getting updates and never one that stops reading the database it points at. From `1.0.0` on, what bumps the minor version here bumps the major one, and new features bump the minor one.

The number doesn't follow DBOS's. Most DBOS releases change nothing that Argus reads, Argus releases when it has something to release, and the database records its schema revision rather than a DBOS version. Which DBOS a release was tested against goes in the "Tested against DBOS …" line of the changelog, and which databases it reads goes in the compatibility table.

### Where the version comes from

Source of truth is the git tag — version is computed by `hatch-vcs` at build time. There's nothing to bump in `pyproject.toml` or `__init__.py`. Untagged builds get a local-version segment (`0.0.2.dev3+g<sha>`) which PyPI rejects, so accidental publishes from non-tagged commits aren't possible.

**Pre-releases.** Use PEP 440 suffixes: `v1.0.0a1`, `v1.0.0rc1`, etc. The `:latest` Docker tag is suppressed for any tag containing `rc`, `a`, or `b`.

**One-time setup** (already in place for this repo, here for reference):
- PyPI: Trusted Publisher pointing at `tmarkovski/dbos-argus` / workflow `release.yml` / environment `pypi`
- GitHub: repo secret `DOCKERHUB_TOKEN`; environment `pypi` (with optional required reviewers for an approval gate)

PyPI rejects re-uploading the same version, so each release must bump the version. If a publish fails partway (e.g. PyPI succeeded but Docker didn't), `gh run rerun <id> --failed` re-runs only the failed jobs.

## Principles

1. Argus is read-only. It only reads from DBOS Transact's `dbos.*` system tables. New features should stay on the read path unless the project scope explicitly changes.
2. The console is a client. It talks only to the Argus backend, never to Postgres directly.
3. Boring is good. Prefer standard, well-documented libraries.

See [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) for community expectations.
