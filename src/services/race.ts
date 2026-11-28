/**
 * RaceRepo (Requirements 15.1, 15.4, 15.5; UI Requirements 30.3, 41.8, 47 to 49), ported from the
 * Reference_Implementation (`vendor/cread/src/data/mock/repos/race.ts`):
 *
 * - a new race waits with its invitations out, sent as Inbox_Items and pushes, until a reader joins;
 *   joining starts a waiting race today, ending two or four weeks later or never;
 * - each racer's race pages count from the page they joined on (Even start);
 * - reading the races settles the reader's running ones to today first (`settleRace`, shared with the
 *   Worker), so a finished race has its result.
 */
import type { Repositories } from '@core/data/repositories';
import type { NewRace, Race, RaceId, RaceLength, RaceResult, ReaderId } from '@core/domain';
import { addDays } from '@core/engines/calendarDay';
import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';

import { standingIn } from '../db/queries/checkpoints';
import { addInboxItem } from '../db/queries/inbox';
import { raceEntries, raceRow, raceView } from '../db/queries/races';
import { readerSummaries } from '../db/queries/readers';
import { requireBook } from '../db/queries/shelves';
import { books, inboxItems, raceReaders, raceResults, races, readers } from '../db/schema';
import { RepoError } from '../rpc/errors';
import { settleReadersRaces } from '../rules/raceClose';
import { newId } from '../shared/ids';
import type { ServiceContext } from './context';
import { requireReader } from './profile';
import { localDay } from './zone';

/** Days a race runs for each length (UI 48.2); unset for no deadline. */
export const RACE_DAYS: Readonly<Record<RaceLength, number | undefined>> = { twoWeeks: 14, fourWeeks: 28, noDeadline: undefined };

const LENGTH_WORDS: Readonly<Record<RaceLength, string>> = { twoWeeks: '2 weeks', fourWeeks: '4 weeks', noDeadline: 'no deadline' };

/** The invitation's detail line: "4 weeks, even start" (the Prototype's wording). */
export function inviteDetail(race: NewRace): string {
  return [LENGTH_WORDS[race.length], ...(race.rules.evenStart ? ['even start'] : []), ...(race.rules.ghostPace ? ['ghost pace'] : [])].join(
    ', ',
  );
}

export function raceService(ctx: ServiceContext): Repositories['race'] {
  const q = ctx.tx;
  const today = () => localDay(ctx.clock.now(), ctx.zone);

  /** The race, if the reader started it, joined it or is invited to it. */
  async function mine(me: ReaderId, id: RaceId) {
    const race = await raceRow(q, id);
    const entries = await raceEntries(q, id);
    if (race.startedBy !== me && !entries.some((e) => e.reader === me)) throw new RepoError('not_found', `Race "${id}" was not found`);
    return { race, entries };
  }

  return {
    async list(): Promise<Race[]> {
      const me = requireReader(ctx);
      if (await settleReadersRaces(q, me, today())) ctx.events.invalidate([me], ['race']);
      const rows = await q
        .selectDistinct({ id: races.id, createdAt: races.createdAt })
        .from(races)
        .leftJoin(raceReaders, eq(raceReaders.race, races.id))
        .where(or(eq(races.startedBy, me), eq(raceReaders.reader, me)))
        .orderBy(asc(races.createdAt), asc(races.id));
      const out: Race[] = [];
      for (const r of rows) out.push(await raceView(q, await raceRow(q, r.id), me, today()));
      return out;
    },

    async get(id: RaceId): Promise<Race> {
      const me = requireReader(ctx);
      const { race } = await mine(me, id);
      return raceView(q, race, me, today());
    },

    async create(input: NewRace): Promise<Race> {
      const me = requireReader(ctx);
      await requireBook(q, input.bookId);
      const invited = [...new Set(input.readers)].filter((id) => id !== me);
      if (invited.length === 0) throw new RepoError('invalid_input', 'No reader is chosen');
      const found = await q.select({ id: readers.id }).from(readers).where(inArray(readers.id, invited));
      if (found.length !== invited.length) throw new RepoError('not_found', 'A chosen reader was not found');

      const now = ctx.clock.now();
      const id = newId('race');
      await q.insert(races).values({
        id,
        bookId: input.bookId,
        startedBy: me,
        length: input.length,
        rules: { ...input.rules },
        state: 'waiting',
        createdAt: now,
      });
      // the creator's race pages count from the page they are on now (Even start)
      const standing = await standingIn(q, me, input.bookId);
      await q
        .insert(raceReaders)
        .values([
          { race: id, reader: me, joined: true, startPage: standing.racePosition },
          ...invited.map((reader) => ({ race: id, reader, joined: false })),
        ]);
      const [title] = await q.select({ title: books.title }).from(books).where(eq(books.id, input.bookId));
      const name = (await readerSummaries(q, [me], null)).get(me)?.name ?? 'A reader';
      for (const reader of invited) {
        await addInboxItem(q, {
          id: `inbox-race-${id}-${reader}`,
          reader,
          from: me,
          kind: 'race_invite',
          message: [{ text: name, bold: true }, { text: ` invites you to race ${title?.title ?? 'a book'}.` }],
          detail: inviteDetail(input),
          action: { kind: 'joinRace', raceId: id, joined: false },
          at: now,
        });
        ctx.jobs.enqueue({
          name: 'push-send',
          data: { reader, kind: 'race_invite', from: me, raceId: id },
          key: `push:race_invite:${id}:${reader}`,
        });
      }
      ctx.events.invalidate(invited, ['inbox', 'race']);
      ctx.events.invalidate([me], ['race']);
      return raceView(q, await raceRow(q, id), me, today());
    },

    async join(id: RaceId): Promise<Race> {
      const me = requireReader(ctx);
      const { race, entries } = await mine(me, id);
      const entry = entries.find((e) => e.reader === me);
      if (entry?.joined === true) return raceView(q, race, me, today());
      if (race.state === 'finished') throw new RepoError('conflict', 'The race is over');
      if (entry === undefined) throw new RepoError('conflict', 'The reader is not invited to this race');
      const day = today();
      const standing = await standingIn(q, me, race.bookId);
      await q
        .update(raceReaders)
        .set({ joined: true, joinedOn: day, startPage: standing.racePosition })
        .where(and(eq(raceReaders.race, id), eq(raceReaders.reader, me)));
      if (race.state === 'waiting') {
        const days = RACE_DAYS[race.length];
        await q
          .update(races)
          .set({ state: 'running', startedOn: day, endsOn: days === undefined ? null : addDays(day, days) })
          .where(eq(races.id, id));
      }
      await q
        .update(inboxItems)
        .set({ action: { kind: 'joinRace', raceId: id, joined: true } })
        .where(
          and(eq(inboxItems.reader, me), sql`${inboxItems.action}->>'kind' = 'joinRace'`, sql`${inboxItems.action}->>'raceId' = ${id}`),
        );
      const others = entries.map((e) => e.reader).filter((r) => r !== me);
      if (others.length > 0) ctx.events.invalidate(others, ['race']);
      ctx.events.invalidate([me], ['race', 'inbox']);
      return raceView(q, await raceRow(q, id), me, day);
    },

    async decline(id: RaceId): Promise<void> {
      const me = requireReader(ctx);
      await mine(me, id);
      await q.delete(raceReaders).where(and(eq(raceReaders.race, id), eq(raceReaders.reader, me), eq(raceReaders.joined, false)));
      await q
        .update(inboxItems)
        .set({ read: true })
        .where(
          and(eq(inboxItems.reader, me), sql`${inboxItems.action}->>'kind' = 'joinRace'`, sql`${inboxItems.action}->>'raceId' = ${id}`),
        );
      ctx.events.invalidate([me], ['race', 'inbox']);
    },

    async result(id: RaceId): Promise<RaceResult> {
      const me = requireReader(ctx);
      const { race } = await mine(me, id);
      if (race.state !== 'finished') throw new RepoError('not_found', `Race "${id}" has not finished`);
      const [row] = await q
        .select()
        .from(raceResults)
        .where(and(eq(raceResults.race, id), eq(raceResults.reader, me)));
      if (row === undefined) throw new RepoError('not_found', `The result of race "${id}" was not found`);
      return {
        raceId: id,
        place: row.place,
        daysFirstToLast: row.daysFirstToLast,
        xpEarned: row.xpEarned,
        checkpointsPassed: row.checkpointsPassed,
        questionsSet: row.questionsSet,
      };
    },
  };
}
