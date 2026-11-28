# Cread_API runbook

What to do, step by step, for the routine and the rare (Requirement 33.4). The setup itself is in
`docs/deploy.md`; the reasons behind each choice are in `docs/decisions.md`.

## Deploy

1. Merge to `main` with the pre-commit gate green (typecheck, lint, the whole suite with the
   Contract_Suite and the query-plan check).
2. If the app's Shared_Core moved, add the new app build's commit to `ALLOWED_CORE_COMMITS` **before**
   releasing that build, and keep the previous one until no phone runs it (Requirement 4.7: other builds get
   `426` and an upgrade prompt).
3. Deploy Staging first: the API, then the Worker, from the same commit. The API migrates at start-up
   under a lock, so several instances may start together.
4. On Staging, check `GET /version` (the commit), `GET /readyz` (200), sign in with the app, read a page,
   and watch the error tracker for ten minutes.
5. Deploy production the same way.

## Roll back

Migrations only move forward, and each is written to keep the previous release working (columns are
added with defaults, never renamed or dropped in the release that stops using them). So:

1. Redeploy the previous image to the API and the Worker. The newer schema stays; the older code ignores
   what it does not know.
2. If a migration itself is wrong, write a new one that corrects it and deploy forward; never edit or
   delete a committed migration.
3. As a last resort, restore the last Backup taken before the deploy (below) into a new database and
   point `DATABASE_URL` at it. Changes since that Backup are lost; say so to the readers affected.

## Migrate

- Make a migration with `npm run db:generate -- --name <what>` after changing `src/db/schema/`; commit
  the SQL and its snapshot together. The suite applies every migration to an empty database.
- A migration that rewrites a large table runs at API start-up and holds the deploy: run it by hand
  first (`npm run db:migrate` with the production `DATABASE_URL`) in a quiet hour, then deploy.

## Rotate secrets

Change one at a time, on Staging first. Sessions, tokens and links that depend on a secret end when it
changes, as the table says.

| Secret                                     | How                                                                                                                              | What it ends                                                 |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `AUTH_SECRET`                              | Set the new value on the API and the Worker, restart both                                                                        | Every session: readers sign in again                         |
| `CDN_SIGNING_KEY`                          | `npx wrangler secret put CDN_SIGNING_KEY` in `tools/cdn`, then the API's variable, then restart                                  | Picture links signed before; phones refetch and get new ones |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Make a new R2 token, set it on both services, restart, then revoke the old token                                                 | Nothing                                                      |
| `RESEND_API_KEY`                           | Make a new key in Resend, set it, restart, then revoke the old                                                                   | Nothing                                                      |
| `DATABASE_URL`, `REDIS_URL` passwords      | Rotate on the add-on, update both services, restart                                                                              | Nothing (jobs resume from Redis)                             |
| `EXPO_ACCESS_TOKEN`                        | Make a new one at Expo, set it on the Worker, restart                                                                            | Nothing                                                      |
| The backup key pair                        | Make a new pair (below), set `BACKUP_PUBLIC_KEY`, restart the Worker; keep the old private key for the Backups it wrote, 8 weeks | Nothing                                                      |

A leaked secret is rotated at once, production first.

## Smoke load test (Requirements 32.1, 38.4; decision I75)

Before each release, against Staging:

1. Once per Staging database, add the load-test readers: `npm run seed:demo -- --reset --load-readers=50`
   (with Staging's variables). They are `load-01@loadtest.invalid` and on, and get no email.
2. Run `npm run loadtest -- --url=https://api.staging.example.com --rps=200 --seconds=60`.
3. It prints the server-side p50, p95 and p99, each call's p95, and failures by call and status, and
   exits 1 over the budget (95 % within 150 ms, 99 % within 400 ms) or above 1 % failed calls.
4. Signing the 50 readers in counts against the per-address limit (60 a minute), so wait a minute
   between runs from one machine.

| Date       | Where                                                                 | Rate           | p95   | p99   | Failed | Result                                                            |
| ---------- | --------------------------------------------------------------------- | -------------- | ----- | ----- | ------ | ----------------------------------------------------------------- |
| 2026-11-28 | Local: one API process on a laptop, PostgreSQL 16 and Redis in Docker | 150/s for 20 s | 19 ms | 23 ms | 0      | Within budget                                                     |
| 2026-11-28 | Same                                                                  | 200/s for 30 s | 1.6 s | 1.7 s | 0      | Over: the one process saturates a core (about 5 ms of CPU a call) |

Staging on the Host is the run that counts. If one API instance misses the budget there, run two: the
API keeps no reader state, so instances add without other changes.

## A failed job

Failed jobs stay in the queue after their fifth attempt (decision I66) and are reported to the error
tracker. Look at them with BullMQ's own tools (for example `bull-board`, run locally against
`REDIS_URL`), fix the cause, and retry them there. Every job is idempotent (Property 12), so a retry
never doubles anything.

## Backups and restore (Requirements 33.4, 39.2; decision I69)

Every night at 02:00 UTC the Worker runs `pg_dump` in its compressed custom format, encrypts it, and
writes it to the private `R2_BACKUPS_BUCKET`:

- `backups/daily/{YYYY-MM-DD}.dump.enc`, the newest 14 kept;
- `backups/weekly/{YYYY-MM-DD}.dump.enc` for Sundays, the newest 8 kept.

A night that already has its Backup is not written again, so a retried job does not duplicate it.

### The operator's key

Backups are encrypted to the operator's RSA public key. The Worker holds the public key only, so it can
write a Backup but cannot read one. Make the key pair once, on the operator's own machine:

```sh
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:4096 -out cread-backup-private.pem
openssl pkey -in cread-backup-private.pem -pubout -out cread-backup-public.pem
```

- Set `BACKUP_PUBLIC_KEY` to the public key's contents, with `\n` for each line break, and set
  `R2_BACKUPS_BUCKET`. Both are required in production; the API and the Worker refuse to start without
  them.
- Keep `cread-backup-private.pem` off the servers, with a second copy somewhere safe (a password manager
  or an offline drive). Without it no Backup can be read.

### Restore

1. Download the Backup to restore from the bucket, for example `backups/daily/2027-05-01.dump.enc`.
2. Decrypt it with the private key:

   ```sh
   npm run backup:decrypt -- 2027-05-01.dump.enc 2027-05-01.dump cread-backup-private.pem
   ```

   The tool refuses a file that was altered or encrypted to another key.

3. Stop the Worker, then restore into an empty database (a new one, or the old one after `--clean`):

   ```sh
   pg_restore --no-owner --dbname "$DATABASE_URL" 2027-05-01.dump
   ```

   Use `pg_restore` 17 or newer. The dump carries the Migrations table, so the API starts without
   migrating again.

4. Point `DATABASE_URL` at the restored database if it is a new one, and start the API and the Worker.
   Phones refetch on reconnect; nothing else needs resetting.

### Restore into Staging and check it

Rehearse on Staging, never on production:

1. Take a recent production Backup from `backups/daily/`.
2. Stop the Staging Worker. Decrypt the Backup and restore it into a new Staging database as above.
3. Point Staging's `DATABASE_URL` at it and start the API, then the Worker.
4. Check: `GET /readyz` answers 200; the Migrations table holds every migration in the repository
   (`select count(*) from drizzle.__drizzle_migrations` against `ls src/db/migrations/*.sql | wc -l`);
   the count of readers and of page-log rows match production's at the Backup's night; one test
   account signs in and sees its shelves.
5. Production data is now on Staging: delete that database when the check is done, and put the
   Demo_Seed back (`npm run seed:demo -- --reset`).
6. Add a row to the rehearsals below.

### Rehearsals

| Date       | Where                          | Result                                                                                                                                                                                        |
| ---------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-11-28 | Local, PostgreSQL 17 in Docker | Migrated schema and a reader dumped, encrypted with the Worker's code, decrypted with `backup:decrypt` and restored into a new database: all 61 tables, the 18 Migrations and the row matched |

Before launch, repeat the rehearsal on EthioDeploy's PostgreSQL from a real nightly Backup, and add a row
here.
