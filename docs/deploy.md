# Deploying the Cread_API

One image runs as two services (Requirement 34): the **API** (`ROLE=api`, a public HTTPS web service)
and the **Worker** (`ROLE=worker`, a background service with no port). Both use Render's PostgreSQL and Key
Value (Redis-compatible) and Cloudflare R2 for objects. The deployment needs only a container image,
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

## Render (the Host)

Render runs the API as a web service and the Worker as a background worker, from the repository's
`Dockerfile`, with Render Postgres 16 and Render Key Value (Valkey) beside them (decision I76). Every
service goes in one region, **Frankfurt**, so they reach each other on Render's private network.
`render.yaml` describes Staging; Production is a copy with its own names, plans and values.

### What it costs

Render's free tier does not fit either environment: free web services sleep after 15 minutes, there is
no free background worker, free Postgres is deleted after 30 days, and free Key Value keeps nothing over
a restart. The smallest paid plans, per environment:

| Service                    | Plan                                  | Price a month |
| -------------------------- | ------------------------------------- | ------------- |
| API (web service)          | `0.5c-512mb`                          | $7            |
| Worker (background worker) | `0.5c-512mb`                          | $7            |
| Postgres 16                | `0.1c-256mb`                          | $6            |
| Key Value                  | `256mb`, persistence on, `noeviction` | $10           |

Prices from [Render's pricing page](https://render.com/pricing), read 28 Nov 2026. Production grows the
Postgres plan first (connections and memory), then a second API instance if the load test asks for it
(decision I75).

### Setting up an environment

1. **Access.** Connect GitHub to the Render workspace with access to this repository **and** the app
   repository `vendor/cread` points to: the image build needs the submodule.
2. **Blueprint.** **New > Blueprint**, pick this repository; Render reads `render.yaml` and creates
   `cread-staging-db`, `cread-staging-redis`, `cread-staging-api` and `cread-staging-worker`, with the
   shared group `cread-staging-shared` (which generates `AUTH_SECRET` and `CDN_SIGNING_KEY`).
3. **Values.** Render asks for every `sync: false` value: `REDIS_URL` (the Key Value's **Connect >
   Internal** URL, the same on both services), `PUBLIC_BASE_URL`, `CDN_BASE_URL`, the R2 token,
   Resend, Google sign-in and `ALLOWED_CORE_COMMITS`. Production also sets `R2_BACKUPS_BUCKET` and
   `BACKUP_PUBLIC_KEY`.
4. **Health and port.** The API's health check is `/healthz`; Render sets `PORT` and the API reads it.
   A deploy that does not turn healthy within 15 minutes is cancelled, and the old one keeps serving.
5. **Domain.** On the API, **Settings > Custom Domains**, add `api.staging.example.com`, set the DNS
   record Render shows, remove any `AAAA` record, and **Verify**. Render issues and renews the
   certificate and redirects HTTP to HTTPS; the API sends HSTS as well (decision I73).
6. **Logs.** The services write JSON to stdout. Render keeps logs for a limited time by plan, so add a
   **Log Stream** to a store that keeps 30 days (Requirement 39.3).
7. **First start.** The API applies pending Migrations at start-up under a lock (Requirement 33.5).
   Then, from a machine with the repository and the book sources, import the catalogue over the
   database's **External** URL:

   ```sh
   DATABASE_URL=… R2_ENDPOINT=… R2_ACCESS_KEY_ID=… R2_SECRET_ACCESS_KEY=… R2_BOOKS_BUCKET=cread-staging-books    CDN_BASE_URL=https://cdn.staging.example.com npm run ingest -- --all
   ```

   Narrow the database's IP allow list to your own address afterwards (`render.yaml` opens it for this).

8. **Staging only.** Load the sample people and pin the clock at the Demo_Date (decision I72):

   ```sh
   ENVIRONMENT=staging DATABASE_URL=… AUTH_SECRET=… PUBLIC_BASE_URL=https://api.staging.example.com    npm run seed:demo -- --reset --load-readers=50
   # then, signed in as corvid@mail.example (its Session_Token as $TOKEN):
   curl -X POST https://api.staging.example.com/dev/clock -H "authorization: Bearer $TOKEN"      -H 'content-type: application/json' -d '{"at": 1807598460000}'
   ```

9. **Check.** `GET /version` shows the service version and the Shared_Core commit; `/readyz` answers
   `{"ok":true}`; the app built with `EXPO_PUBLIC_BACKEND=http` and `EXPO_PUBLIC_API_URL` set to the API
   signs in.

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
| `ROLE`                                                    | yes        | `api` or `worker`                                                    |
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
