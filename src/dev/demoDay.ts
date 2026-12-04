/**
 * Staging's demo world runs on the pinned Demo_Date (decision I72), while the scheduled sweeps run on real
 * time for every other account. When "Next day" moves the pin, this closes the day the demo world just
 * left, as the sweeps would at that time: the day of the shared demo account and of the sample readers,
 * and the races that only they run. Real accounts and their races are never touched at the pinned time.
 */
import type { RaceId, ReaderId } from '@core/domain';
import { and, eq, isNull, like, lte, or } from 'drizzle-orm';

import type { Db } from '../db/client';
import { authUsers, raceReaders, races, readers } from '../db/schema';
import { closeReaderDay } from '../rules/dayClose';
import { settleRace } from '../rules/raceClose';
import { DEMO_EMAIL } from '../services/demo';
import { localDay } from '../services/zone';

/** The demo world's readers: the shared demo account, the Demo_Worlds' and the sample readers (no sign-in of their own). */
export async function demoWorldReaders(db: Db): Promise<{ id: ReaderId; zone: string }[]> {
  const rows = await db
    .select({ id: readers.id, zone: readers.timeZone })
    .from(readers)
    .leftJoin(authUsers, eq(authUsers.id, readers.userId))
    .where(
      and(
        isNull(readers.deletedAt),
        // the shared demo account, the Demo_Worlds' accounts (`corvid+{world}@`) and every sample reader
        or(isNull(readers.userId), eq(authUsers.email, DEMO_EMAIL), like(authUsers.email, 'corvid+%@mail.example')),
      ),
    );
  return rows.map((r) => ({ id: r.id as ReaderId, zone: r.zone }));
}

/** Closes the demo world's days and settles its own running races at the pinned instant `at`. */
export async function closeDemoDay(db: Db, at: number): Promise<{ readers: ReaderId[]; races: number }> {
  const world = await demoWorldReaders(db);
  for (const r of world) await db.transaction((tx) => closeReaderDay(tx, r.id, at, r.zone));

  const ids = new Set<string>(world.map((r) => r.id));
  const today = localDay(at, 'UTC');
  const running = await db
    .select({ id: races.id })
    .from(races)
    .where(and(eq(races.state, 'running'), or(isNull(races.startedOn), lte(races.startedOn, today))));
  let settled = 0;
  for (const { id } of running) {
    const racers = await db.select({ reader: raceReaders.reader }).from(raceReaders).where(eq(raceReaders.race, id));
    // a race with any real account in it follows real time, through the sweep
    if (racers.length === 0 || racers.some((r) => !ids.has(r.reader))) continue;
    const result = await db.transaction((tx) => settleRace(tx, id as RaceId, today));
    if (result.changed) settled += 1;
  }
  return { readers: world.map((r) => r.id), races: settled };
}
