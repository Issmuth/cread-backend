# Deploying the Cread_API

One image runs as two services (Requirement 34): the **API** (`ROLE=api`, a public HTTPS web service)
and the **Worker** (`ROLE=worker`, a background service with no port). Both use the Host's PostgreSQL
and Redis add-ons and Cloudflare R2 for objects. The deployment needs only a container image,
environment variables, a public HTTPS port, the Health_Endpoints and outbound connections, so it runs
unchanged on any Host that offers those.

Production and Staging are two copies of everything below: their own services, Database, Redis,
buckets and domains, from the same image (Requirement 34.4).

## What you need first

| Item                              | Where                          | Notes                                                                                                                                                                                                     |
| --------------------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The repository with its submodule | GitHub                         | The image builds `vendor/cread`. Whether EthioDeploy fetches submodules is still open (`docs/decisions.md`, Needing the user 1). If it does not, build the image in CI and push it to a registry (below). |
| A Cloudflare account              | Cloudflare                     | R2 buckets, the CDN domain, the uploads edge Worker                                                                                                                                                       |
| A domain                          | Your DNS                       | `api.`, `cdn.` (and `api.staging.`, `cdn.staging.`)                                                                                                                                                       |
| Resend                            | resend.com                     | A verified sending domain with SPF and DKIM                                                                                                                                                               |
| An error-tracking project         | Sentry or a compatible service | Optional; its DSN                                                                                                                                                                                         |
| The operator's backup key pair    | Your own machine               | `docs/runbook.md`, "The operator's key"                                                                                                                                                                   |

## Cloudflare (both Hosts)

1. **Buckets.** Make three R2 buckets per environment: `cread-books` (public, read through the CDN),
   `cread-uploads` (private) and `cread-backups` (private). Make an R2 API token with object read and
   write on the three; it gives `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` and the account endpoint
   `R2_ENDPOINT` (`https://<account>.r2.cloudflarestorage.com`).
2. **Books on the CDN.** Connect `cread-books` to the custom domain `cdn.example.com`. Book_Version files
   are written with `Cache-Control: public, max-age=31536000, immutable` (Requirement 11.1).
3. **Uploads at the edge.** The API signs picture URLs on the same domain, under `/uploads/`
   (decision I64). Deploy the edge Worker that checks those signatures and reads the private bucket:

   ```sh
   cd tools/cdn
   # set the routes and bucket names in wrangler.toml to yours first
   npx wrangler secret put CDN_SIGNING_KEY --env production   # the API's CDN_SIGNING_KEY
   npx wrangler deploy --env production
   ```

   Check it: an unsigned `https://cdn.example.com/uploads/anything` answers 403.

4. **Lifecycle (optional).** Export_Bundles under `exports/` in the uploads bucket are deleted by the
   Worker after 7 days. An R2 lifecycle rule deleting `exports/` after 8 days is a safety net.

## EthioDeploy (first Host)

EthioDeploy runs long-lived containers from a Dockerfile, with PostgreSQL 16 and Redis add-ons and
always-on background workers. Its console names may differ from these steps; what each step needs is
what matters.

1. **Add-ons.** Create a PostgreSQL 16 database and a Redis instance. Note their connection URLs
   (`DATABASE_URL`, `REDIS_URL`). Check that `CREATE EXTENSION pg_trgm` is allowed (Needing the user 2).
2. **The API service.** Create a web service from the repository's `Dockerfile`:
   - environment: every variable in the table below, with `ROLE=api`;
   - port: `3000` (or set `PORT`), served publicly over HTTPS;
   - health check: `GET /healthz` for liveness, `GET /readyz` for readiness (503 while the Database
     or Redis is down);
   - instances: start with one; more need nothing else (pins, events and jobs go through Redis).
3. **The Worker.** Create a background worker from the same image and variables, with `ROLE=worker`
   and no port. Run exactly one: it registers the schedules and runs the jobs.
4. **Domain.** Point `api.example.com` at the API service, with the Host's TLS certificate. The API
   sends HSTS and refuses plain-HTTP changes outside development (decision I73), so TLS must end at the
   Host's proxy with `X-Forwarded-Proto` set.
5. **Logs.** The services write JSON to stdout. Set the Host's log retention to 30 days
   (Requirement 39.3); if it keeps fewer, ship the logs to a store that keeps 30.
6. **First start.** The API applies pending Migrations at start-up under a lock (Requirement 33.5).
   Then import the catalogue once, from a machine with the repository and the book sources:

   ```sh
   DATABASE_URL=… R2_ENDPOINT=… R2_ACCESS_KEY_ID=… R2_SECRET_ACCESS_KEY=… R2_BOOKS_BUCKET=cread-books \
   CDN_BASE_URL=https://cdn.example.com npm run ingest -- --all
   ```

7. **Staging only.** Load the sample people and pin the clock at the Demo_Date (decision I72):

   ```sh
   ENVIRONMENT=staging DATABASE_URL=… AUTH_SECRET=… PUBLIC_BASE_URL=https://api.staging.example.com npm run seed:demo
   # then, signed in as corvid@mail.example (its Session_Token as $TOKEN):
   curl -X POST https://api.staging.example.com/dev/clock -H "authorization: Bearer $TOKEN" \
     -H 'content-type: application/json' -d '{"at": 1807598460000}'
   ```

8. **Check.** `GET /version` shows the service version and the Shared_Core commit; the app built with
   `EXPO_PUBLIC_BACKEND=http` and `EXPO_PUBLIC_API_URL=https://api.example.com` signs in.

### If the Host does not fetch submodules

Build and push the image elsewhere, then deploy it by reference:

```sh
git submodule update --init
docker build -t registry.example.com/cread-backend:$(git rev-parse --short HEAD) .
docker push registry.example.com/cread-backend:$(git rev-parse --short HEAD)
```

## Render (fallback Host)

The same two services, as Render names them:

1. **Render Postgres** (version 16) and **Render Key Value** (Redis-compatible): their internal URLs are
   `DATABASE_URL` and `REDIS_URL`.
2. **A Web Service** from the repository's `Dockerfile` (or the pushed image), with the variables below,
   `ROLE=api`, health check path `/healthz`, and the custom domain `api.example.com`.
3. **A Background Worker** from the same image and variables, with `ROLE=worker`, one instance.
4. Set log retention, or a log stream, to keep 30 days.

Railway, Fly.io, DigitalOcean App Platform or a Coolify server work the same way: one web service, one
worker, a PostgreSQL and a Redis.

## Environment variables

Both services take the same variables; only `ROLE` differs. `.env.example` lists them with examples.
The API and the Worker refuse to start, naming each bad variable, when one is missing or invalid
(Requirement 3).

| Variable                                                  | Required   | What it is                                                           |
| --------------------------------------------------------- | ---------- | -------------------------------------------------------------------- |
| `ROLE`                                                    | yes        | `api` or `worker`                                                    |
| `ENVIRONMENT`                                             | yes        | `production`, `staging` or `development`                             |
| `PORT`                                                    | no         | The API's port (3000)                                                |
| `PUBLIC_BASE_URL`                                         | yes        | `https://api.example.com`, used in emailed links                     |
| `LOG_LEVEL`                                               | no         | `info` by default                                                    |
| `DATABASE_URL`, `DATABASE_POOL_SIZE`                      | yes, no    | The PostgreSQL add-on; pool size 10                                  |
| `REDIS_URL`                                               | yes        | The Redis add-on                                                     |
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
