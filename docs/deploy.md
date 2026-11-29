# Deploying the Cread_API

One image runs as two services (Requirement 34): the **API** (`ROLE=api`, a public HTTPS web service)
and the **Worker** (`ROLE=worker`, a background service with no port). While there are no readers they run as one
process (`ROLE=all`) on Render's free plan; they use PostgreSQL, Redis and Cloudflare R2 for objects. The deployment needs only a container image,
environment variables, a public HTTPS port, the Health_Endpoints and outbound connections, so it runs
unchanged on any Host that offers those.

Production and Staging are two copies of everything below: their own services, Database, Redis,
buckets and domains, from the same image (Requirement 34.4).

## What you need first

| Item                              | Where                          | Notes                                                                             |
| --------------------------------- | ------------------------------ | --------------------------------------------------------------------------------- |
| The repository with its submodule | GitHub                         | The image builds `vendor/cread`; Render needs access to both repositories (below) |
| A Cloudflare account              | Cloudflare                     | R2 buckets, the CDN domain, the uploads edge Worker                               |
| A Render workspace                | render.com                     | Connected to GitHub                                                               |
| A domain                          | Your DNS                       | `api.`, `cdn.` (and `api.staging.`, `cdn.staging.`)                               |
| Resend                            | resend.com                     | A verified sending domain with SPF and DKIM                                       |
| An error-tracking project         | Sentry or a compatible service | Optional; its DSN                                                                 |
| The operator's backup key pair    | Your own machine               | `docs/runbook.md`, "The operator's key"                                           |

## Cloudflare

The CDN is one Cloudflare Worker (`tools/cdn/uploadsWorker.ts`, decision I81): it serves the books
bucket under `/books/` with immutable caching and signed pictures under `/uploads/`, both through R2
bindings, so neither bucket is public and no domain is needed; its `workers.dev` address is
`CDN_BASE_URL`.

1. **Buckets.** Make the R2 buckets of the environment, all private: `cread-staging-books` and
   `cread-staging-uploads` for Staging (`cread-books`, `cread-uploads` and `cread-backups` for
   production). Make an R2 API token with object read and write on them; it gives `R2_ACCESS_KEY_ID`,
   `R2_SECRET_ACCESS_KEY` and the account endpoint `R2_ENDPOINT` (`https://<account>.r2.cloudflarestorage.com`).
2. **The Worker.** From `tools/cdn`, logged in with `npx wrangler login`:

   ```sh
   npx wrangler deploy --env staging
   npx wrangler secret put CDN_SIGNING_KEY --env staging   # the same value as the API's CDN_SIGNING_KEY
   ```

   Wrangler prints the address, `https://cread-cdn-staging.<your subdomain>.workers.dev`: that is
   `CDN_BASE_URL` for the API and for `npm run ingest`. Check it: an unsigned
   `…/uploads/anything` answers 403, and after the ingest a `…/books/<id>/<hash>/text.json` answers 200.

3. **A domain, later.** Add a route for `cdn.example.com/*` in `wrangler.toml`'s production block, and
   set `CDN_BASE_URL` to it; Book_Version URLs are written at ingest, so ingest again after a change.
4. **Lifecycle (optional).** Export_Bundles under `exports/` in the uploads bucket are deleted by the
   Worker after 7 days. An R2 lifecycle rule deleting `exports/` after 8 days is a safety net.

## Render (the Host)

The API and the Worker run from the repository's `Dockerfile` on Render (decision I76), with Redis on
Render Key Value (Valkey) and, while there are no readers, the Database on Neon (decision I79). Every
Render service goes in **Frankfurt**.

### Now: the free setup

`render.yaml` describes it, at $0 a month:

| Part                                     | Where                                            | Plan                 | Limits                                                                                                                                                |
| ---------------------------------------- | ------------------------------------------------ | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| API and Worker, one process (`ROLE=all`) | Render web service                               | `free`               | Sleeps after 15 minutes without requests and takes about a minute to wake; timed jobs catch up when it does; WebSocket connections end when it sleeps |
| Redis                                    | Render Key Value                                 | `free`, `noeviction` | 25 MB, nothing kept over a restart; the schedules are registered again at start                                                                       |
| Database                                 | [Neon](https://neon.com/docs/introduction/plans) | Free                 | 1 GB, 100 compute-hours a month, pauses after 5 idle minutes                                                                                          |

Backups are off on this setup (they need `R2_BACKUPS_BUCKET` and `BACKUP_PUBLIC_KEY`), and the smoke load
test means little on a free instance.

1. **Neon.** Create a project in the EU (Frankfurt) region with PostgreSQL 16. From **Connect**, copy the
   **direct** connection string, not the pooled one (its host has no `-pooler`): the migrations hold a
   session lock. Keep `sslmode=require` in it.
2. **Access.** Connect GitHub to the Render workspace with access to this repository **and** the app
   repository `vendor/cread` points to: the image build needs the submodule.
3. **Blueprint.** **New > Blueprint**, pick this repository. Render creates `cread-staging` and
   `cread-staging-redis`, generates `AUTH_SECRET` and `CDN_SIGNING_KEY`, and asks for the `sync: false`
   values: `DATABASE_URL` (Neon), `REDIS_URL` (the Key Value's **Connect > Internal** URL),
   `PUBLIC_BASE_URL`, `CDN_BASE_URL`, the R2 token, Resend, Google sign-in and `ALLOWED_CORE_COMMITS`.
   `ALLOWED_CORE_COMMITS` must include the app's `eas.json` preview `EXPO_PUBLIC_CORE_COMMIT`, the commit
   `vendor/cread` is pinned to (`src/shared/coreCommit.ts`); otherwise the APK gets `426` on every call.
4. **Health and port.** The health check is `/healthz`; Render sets `PORT` and the API reads it.
5. **Domain.** On the service, **Settings > Custom Domains**, add `api.staging.example.com`, set the DNS
   record Render shows, remove any `AAAA` record, and **Verify**. Render issues the certificate.
6. **First start.** The service migrates at start-up. Then, from a machine with the repository and the
   book sources, import the catalogue with the Neon connection string:

   ```sh
   DATABASE_URL=… R2_ENDPOINT=… R2_ACCESS_KEY_ID=… R2_SECRET_ACCESS_KEY=… R2_BOOKS_BUCKET=cread-staging-books    CDN_BASE_URL=https://cdn.staging.example.com npm run ingest -- --all
   ```

7. **Staging only.** Load the sample people and pin the clock at the Demo_Date (decision I72):

   ```sh
   ENVIRONMENT=staging DATABASE_URL=… AUTH_SECRET=… PUBLIC_BASE_URL=https://api.staging.example.com    npm run seed:demo -- --reset --load-readers=50
   # then, signed in as corvid@mail.example (its Session_Token as $TOKEN):
   curl -X POST https://api.staging.example.com/dev/clock -H "authorization: Bearer $TOKEN"      -H 'content-type: application/json' -d '{"at": 1807598460000}'
   ```

   `AUTH_SECRET` is the value Render generated (the service's **Environment** page).

8. **Check.** `GET /version` shows the version and the Shared_Core commit, `/readyz` answers
   `{"ok":true}` (after a wake-up, give it a minute), and an app built with `EXPO_PUBLIC_BACKEND=http`
   and `EXPO_PUBLIC_API_URL` set to the service signs in.

### Later: when readers arrive

Nothing in the code changes; `render.yaml` grows:

| Step            | Change                                                                                               | Price a month |
| --------------- | ---------------------------------------------------------------------------------------------------- | ------------- |
| Always on       | The web service to `0.5c-512mb`: no sleeping, so jobs and live updates never pause                   | $7            |
| Separate Worker | `ROLE=api` on the web service, a `worker` service with `ROLE=worker` on `0.5c-512mb`                 | $7            |
| Lasting Redis   | Key Value `256mb`, persistence `journal-snapshot`                                                    | $10           |
| Database        | Render Postgres 16 `0.1c-256mb` and up, or Neon's paid plan; move with `pg_dump` (end of this guide) | from $6       |
| Backups         | `R2_BACKUPS_BUCKET` and `BACKUP_PUBLIC_KEY` (required once `ENVIRONMENT=production`)                 | R2 storage    |

Then run the smoke load test against it (`docs/runbook.md`), add a second API instance if one misses the
budget, and keep logs for 30 days with a Render **Log Stream** (Requirement 39.3).

### If Render does not fetch the submodule

Render's docs do not say whether a Docker build fetches git submodules. If the first build fails on
`vendor/cread`, build the image in GitHub Actions, push it to a registry, and point both services at the
image instead of the repository:

```sh
git submodule update --init
docker build -t ghcr.io/<owner>/cread-backend:$(git rev-parse --short HEAD) .
docker push ghcr.io/<owner>/cread-backend:$(git rev-parse --short HEAD)
```

### Other Hosts

Nothing depends on Render: Railway, Fly.io, DigitalOcean App Platform or a Coolify server work the same
way, with one web service, one worker, a PostgreSQL 16 with `pg_trgm`, and a Redis that keeps its data
and never evicts. Moving is the steps at the end of this guide.

## Environment variables

Both services take the same variables; only `ROLE` differs. `.env.example` lists them with examples.
The API and the Worker refuse to start, naming each bad variable, when one is missing or invalid
(Requirement 3).

| Variable                                                  | Required   | What it is                                                           |
| --------------------------------------------------------- | ---------- | -------------------------------------------------------------------- |
| `ROLE`                                                    | yes        | `api`, `worker`, or `all` for both in one process (decision I79)     |
| `ENVIRONMENT`                                             | yes        | `production`, `staging` or `development`                             |
| `PORT`                                                    | no         | The API's port; Render sets it                                       |
| `PUBLIC_BASE_URL`                                         | yes        | `https://api.example.com`, used in emailed links                     |
| `LOG_LEVEL`                                               | no         | `info` by default                                                    |
| `DATABASE_URL`, `DATABASE_POOL_SIZE`                      | yes, no    | Render Postgres; pool size 10, within the plan's connection limit    |
| `REDIS_URL`                                               | yes        | Render Key Value's Internal URL                                      |
| `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | yes        | The R2 token                                                         |
| `R2_BOOKS_BUCKET`, `R2_UPLOADS_BUCKET`                    | yes        | The public and private buckets                                       |
| `CDN_BASE_URL`, `CDN_SIGNING_KEY`                         | yes        | The CDN domain, and the key the edge Worker shares                   |
| `R2_BACKUPS_BUCKET`, `BACKUP_PUBLIC_KEY`                  | production | The backup bucket and the operator's public key (decision I69)       |
| `AUTH_SECRET`                                             | yes        | 32 or more random characters                                         |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`                | no         | Google sign-in, set together                                         |
| `RESEND_API_KEY`, `EMAIL_FROM`                            | yes        | Email                                                                |
| `EXPO_ACCESS_TOKEN`                                       | no         | Only with Expo's enhanced push security                              |
| `ALLOWED_CORE_COMMITS`                                    | yes        | The app builds' Shared_Core commits the API accepts, comma-separated |
| `ERROR_TRACKING_DSN`                                      | no         | Where unexpected errors go (decision I73)                            |

Generate secrets with `openssl rand -base64 48`. Keep production and staging secrets apart.

## Domains

| Domain                                               | Points at                                                                      |
| ---------------------------------------------------- | ------------------------------------------------------------------------------ |
| `api.example.com`                                    | The API service                                                                |
| `cdn.example.com`                                    | The `cread-books` bucket; `/uploads/*` is the edge Worker over `cread-uploads` |
| `api.staging.example.com`, `cdn.staging.example.com` | The same for Staging                                                           |

The app reaches only `EXPO_PUBLIC_API_URL` and the URLs the API hands it, so a Host move changes only
the API's DNS.

## Moving between Hosts

Nothing in the services depends on the Host, so a move is data and DNS:

1. Create the add-ons and both services on the new Host with the same variables, but the new
   `DATABASE_URL` and `REDIS_URL`. Leave the new Worker stopped.
2. Lower the TTL of `api.example.com` to a minute, a day ahead.
3. Stop the old Worker, then put the old API into maintenance (scale to zero, or stop it).
4. Copy the Database: `pg_dump --format=custom` from the old one and `pg_restore --no-owner` into the
   new one, or restore the last nightly Backup (`docs/runbook.md`). Redis holds nothing that must move:
   jobs are re-scheduled at start, limits and live connections start fresh.
5. Start the new API, check `/readyz` and `/version`, then the new Worker.
6. Point `api.example.com` at the new API. Phones reconnect on their own.
7. Keep the old Host's Database for a week, then delete it.

R2 and the CDN stay where they are, so nothing in the buckets moves.
