/**
 * Imported first by `src/main.ts`: the server reads dates in UTC, so the Shared_Core's day engines
 * work on wall instants (see `services/zone.ts`). Node applies a TZ change made at run time.
 */
process.env.TZ = 'UTC';
