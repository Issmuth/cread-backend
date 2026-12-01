# Cread backend

The server for [Cread](https://github.com/Issmuth/cread), a social reading companion. It keeps readers'
accounts, reading, streaks, races, clubs and exchanges in PostgreSQL, runs the timed rules (day close,
week close, race deadlines, push reminders) in a worker, pushes live updates to phones, and serves book
texts and art from a CDN.

Staging runs at `https://cread-staging.onrender.com`. The app's install instructions are in the
[app README](https://github.com/Issmuth/cread#try-it-android).

## How it fits the app

The app reaches every piece of server data through 22 typed repository interfaces. This service
implements exactly those interfaces, so the app swaps its in-app mock backend for a generic HTTP adapter
and no screen changes.

- **One contract.** Each repository method is one route: `POST /rpc/:repo/:method` with `{ args: [...] }`.
  The route validates the arguments, runs the service method in one database transaction and returns its
  result. A contract suite runs the app's own repository tests against this server.
- **One set of rules.** The app's pure engines (streaks, checkpoints, race gating, exchange rules, book
  art…) are vendored at a pinned commit in `vendor/cread` and imported, not ported. Every request sends
  that commit in `X-Cread-Core`. A build whose commit isn't in `ALLOWED_CORE_COMMITS` gets `426` and an
  upgrade prompt.
- **Live updates.** `GET /live` sends `{ areas }` invalidation events (WebSocket, or server-sent events
  where upgrades aren't allowed), so the phone refetches only what changed.
- **Time is injected.** Nothing calls `Date.now()`. Every rule takes the server clock and the reader's time
  zone, which is what makes day and week boundaries testable (and lets Staging pin its clock).

## Stack

| Concern | Choice |
| --- | --- |
| Runtime | Node.js 22, TypeScript (strict), ES modules |
| HTTP | Hono on `@hono/node-server`, WebSocket via `@hono/node-ws` |
| Database | PostgreSQL 16 through Drizzle ORM; SQL migrations in `src/db/migrations`, applied at start-up under a lock |
| Jobs, limits, fan-out | Redis with BullMQ, a Redis rate limiter and pub/sub |
| Auth | Better Auth: email and password, Google, email sign-in links |
| Email | Resend |
| Files | Cloudflare R2: a public books bucket behind the CDN, a private uploads bucket with pre-signed uploads |
| Push | Expo push service |
| Tests | Vitest, fast-check property tests, PGlite (in-process PostgreSQL) and an in-memory Redis, so no Docker |

## Layout

| Path | Contents |
| --- | --- |
| `src/main.ts` | Entry point: `api`, `worker`, or `all` (both in one process) |
| `src/rpc/` | The RPC dispatcher: auth, core-commit check, rate limits, transactions |
| `src/services/` | One service per repository (reading, streak, race, club, exchange, league…) |
| `src/jobs/` | Schedules and sweeps the worker runs; every job is idempotent and keyed |
| `src/live/`, `src/push/` | Live channel and push notifications |
| `src/auth/`, `src/storage/`, `src/legal/` | Sign-in, CDN and uploads, the public privacy page |
| `tools/` | Catalogue ingest, demo seed, load test, backups, core pin |
| `test/` | Unit, property, contract and migration tests |
| `docs/` | `deploy.md` (setup), `runbook.md` (operations), `decisions.md` (the reasons) |

## Running it

```bash
git submodule update --init      # vendor/cread, the app's shared core
npm install
npm test                         # the whole suite; needs no database or network
```

To serve the API you need PostgreSQL 16, Redis and the variables listed in `.env.example`
(`docs/deploy.md` explains each one). Put them in a gitignored env file and start:

```bash
npx tsx --env-file=.env.local src/main.ts api      # or: worker, all
```

| Command | What it does |
| --- | --- |
| `npm run dev` | API with reload (reads variables from the environment) |
| `npm run typecheck`, `npm run lint` | Checks; the pre-commit hook runs these and the full suite |
| `npm run build` | Bundles `dist/` for the Docker image |
| `npm run ingest` | Publishes the app's catalogue (texts, covers, spines, checkpoints) to the database and CDN |
| `npm run seed:demo` | Creates the demo reader and its friends on Staging |
| `npm run core:pin` | Records the `vendor/cread` commit after moving the pin |

## Health and deploy

`GET /healthz` (process up), `GET /readyz` (database and Redis reachable), `GET /version` (service version
and shared-core commit). Staging is a Render Blueprint (`render.yaml`): one Docker web service running the
API and the worker together, Render Key Value for Redis, and the database on Neon. See `docs/deploy.md`
and `docs/runbook.md`.
