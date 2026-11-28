# Cread_API runbook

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

### Rehearsals

| Date       | Where                          | Result                                                                                                                                                                                        |
| ---------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-11-28 | Local, PostgreSQL 17 in Docker | Migrated schema and a reader dumped, encrypted with the Worker's code, decrypted with `backup:decrypt` and restored into a new database: all 61 tables, the 18 Migrations and the row matched |

Before launch, repeat the rehearsal on EthioDeploy's PostgreSQL from a real nightly Backup, and add a row
here.
