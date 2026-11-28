/**
 * PlaceRepo (Requirement 23; UI Requirements 60.10 to 60.14, 64), ported from the Reference_Implementation
 * (`vendor/cread/src/data/mock/repos/place.ts`): search through the PlaceSearch (decision I59), the reader's
 * saved places, saved once per place name "saved today", and the meeting places of the reader's clubs.
 */
import type { Repositories } from '@core/data/repositories';
import type { ClubPlace, PublicPlace, SavedPlace } from '@core/domain';
import { and, asc, eq, isNotNull } from 'drizzle-orm';

import type { Executor } from '../db/queries/streak';
import { clubMembers, clubs, savedPlaces } from '../db/schema';
import { RepoError } from '../rpc/errors';
import type { ServiceContext } from './context';
import type { PlaceSearch } from './placeSearch';
import { requireReader } from './profile';
import { localDay } from './zone';

const PLACE_TYPES: readonly PublicPlace['type'][] = ['café', 'library', 'bookshop', 'museum'];

export interface PlaceServiceDeps {
  readonly places: PlaceSearch;
}

/** Saves the place "saved today" unless a place of that name is saved (Reference_Implementation `savePlaceIn`). */
export async function savePlace(q: Executor, reader: string, place: PublicPlace, now: number, zone: string): Promise<SavedPlace> {
  if (place.name.trim().length === 0 || !PLACE_TYPES.includes(place.type))
    throw new RepoError('invalid_input', 'Only a named public place can be saved');
  const copy = { name: place.name, street: place.street, type: place.type };
  await q.insert(savedPlaces).values({ reader, name: place.name, place: copy, savedAt: now }).onConflictDoNothing();
  const [row] = await q
    .select()
    .from(savedPlaces)
    .where(and(eq(savedPlaces.reader, reader), eq(savedPlaces.name, place.name)));
  return { place: row?.place ?? copy, savedOn: localDay(row?.savedAt ?? now, zone) };
}

export function placeService(deps: PlaceServiceDeps) {
  return (ctx: ServiceContext): Repositories['place'] => {
    const q = ctx.tx;
    return {
      async search(query: string): Promise<PublicPlace[]> {
        requireReader(ctx);
        return deps.places.search(q, query);
      },

      async saved(): Promise<SavedPlace[]> {
        const me = requireReader(ctx);
        const rows = await q
          .select()
          .from(savedPlaces)
          .where(eq(savedPlaces.reader, me))
          .orderBy(asc(savedPlaces.savedAt), asc(savedPlaces.name));
        return rows.map((r) => ({ place: r.place, savedOn: localDay(r.savedAt, ctx.zone) }));
      },

      async save(place: PublicPlace): Promise<SavedPlace> {
        const me = requireReader(ctx);
        const saved = await savePlace(q, me, place, ctx.clock.now(), ctx.zone);
        ctx.events.invalidate([me], ['place']);
        return saved;
      },

      async remove(name: string): Promise<void> {
        const me = requireReader(ctx);
        const gone = await q
          .delete(savedPlaces)
          .where(and(eq(savedPlaces.reader, me), eq(savedPlaces.name, name)))
          .returning({ name: savedPlaces.name });
        if (gone.length === 0) throw new RepoError('not_found', `Place "${name}" is not saved`);
        ctx.events.invalidate([me], ['place']);
      },

      async clubPlaces(): Promise<ClubPlace[]> {
        const me = requireReader(ctx);
        const rows = await q
          .select({ id: clubs.id, name: clubs.name, meeting: clubs.meeting })
          .from(clubMembers)
          .innerJoin(clubs, eq(clubs.id, clubMembers.club))
          .where(and(eq(clubMembers.reader, me), isNotNull(clubs.meeting)))
          .orderBy(asc(clubMembers.joinedAt), asc(clubs.id));
        // once per place name, as the Reference_Implementation adds them
        const seen = new Set<string>();
        return rows.flatMap((r): ClubPlace[] => {
          if (r.meeting === null || seen.has(r.meeting.place.name)) return [];
          seen.add(r.meeting.place.name);
          return [
            {
              clubId: r.id,
              clubName: r.name,
              place: r.meeting.place,
              ...(r.meeting.day !== undefined ? { day: r.meeting.day } : {}),
              ...(r.meeting.time !== undefined ? { time: r.meeting.time } : {}),
            },
          ];
        });
      },
    };
  };
}
