/**
 * ClubRepo (Requirements 19, 12.5; UI Requirements 27.6, 50, 52 to 54), ported from the
 * Reference_Implementation (`vendor/cread/src/data/mock/repos/club.ts`):
 *
 * - joining a club counts the reader, puts its book on their Reading shelf (Requirement 12.5) and takes
 *   them into the read-along it hosts; leaving undoes the club and the read-along;
 * - a new club has the reader as founder and the chosen readers as members, and tells the founder about
 *   new notes; its meeting place joins the club places;
 * - a club's notes are its members' notes under the note visibility rule;
 * - members' status is derived (decision I58): the founder; quiet after 3 days without a page of the book;
 *   behind at 2 chapters or more behind the club's furthest member; else on pace;
 * - a read-along's entries are placed in the current text by the dated heading that opens each, unlock on
 *   their date in the reader's Local_Day, and are marked read by the reader.
 */
import type { Repositories } from '@core/data/repositories';
import type {
  Club,
  ClubDetail,
  ClubId,
  ClubMember,
  ClubPace,
  Heading,
  ISODate,
  MemberStatus,
  NewClub,
  ReadAlong,
  ReadAlongEntry,
  ReadAlongId,
  ReaderId,
  ReaderSummary,
} from '@core/domain';
import { PARAGRAPH_SEPARATOR } from '@core/domain';
import { and, asc, count, eq, inArray, isNull } from 'drizzle-orm';

import { chapterOfPage, chapterStarts } from '../db/queries/chapters';
import { readerSummaries, worldOf } from '../db/queries/readers';
import { putOnReading, requireBook } from '../db/queries/shelves';
import { blockedBetween, friendIds } from '../db/queries/social';
import type { Executor } from '../db/queries/streak';
import { clubMembers, clubs, readAlongMembers, readAlongRead, readAlongs, readers, readingStates, shelfEntries } from '../db/schema';
import { RepoError } from '../rpc/errors';
import { newId } from '../shared/ids';
import type { BookTextLoader } from '../storage/bookText';
import type { ServiceContext } from './context';
import { noteService } from './note';
import { requireReader } from './profile';
import { localDay } from './zone';

/** A new club's week and due line by Pace (Reference_Implementation `NEW_CLUB_LINES`). */
const NEW_CLUB_LINES: Readonly<Record<ClubPace, { week: string; due: string }>> = {
  fourChaptersAWeek: { week: 'Chapters 1 to 4', due: 'Starts Monday · four chapters a week' },
  chapterADay: { week: 'Chapter 1', due: 'Starts Monday · a chapter a day' },
};
/** Days without a page of the club's book before a member reads as quiet. */
export const QUIET_DAYS = 3;
/** Chapters behind the club's furthest member before a member reads as behind. */
export const BEHIND_CHAPTERS = 2;

/** A dated diary or letter heading in the text: "_3 May._", "_9 May._" (Reference_Implementation). */
// the italics underscore, or the zero-width space the Text_Pipeline now prints for it (device review)
const DATED_HEADING = /^\W?[_\u200B]\d{1,2} [A-Z][a-z]+\./;
/** A mark as written (`_3 May.`) and as the typeset text holds it. */
const markForms = (mark: string): string[] => [mark, mark.replace(/_/g, '\u200B')];
/** Where the first chapter after `at` starts, or `end` when none does. */
const nextChapterStart = (headings: readonly Heading[], at: number, end: number): number =>
  headings.find((h) => h.level === 'chapter' && h.offset > at)?.offset ?? end;

type ClubRow = typeof clubs.$inferSelect;

export interface ClubServiceDeps {
  readonly texts: BookTextLoader;
}

async function toClub(q: Executor, row: ClubRow): Promise<Club> {
  // a reader who asked to be deleted is neither counted nor named founder (Requirement 7.4)
  const [members] = await q
    .select({ n: count() })
    .from(clubMembers)
    .innerJoin(readers, eq(readers.id, clubMembers.reader))
    .where(and(eq(clubMembers.club, row.id), isNull(readers.deletedAt)));
  const [founder] =
    row.founder === null
      ? []
      : await q
          .select({ id: readers.id })
          .from(readers)
          .where(and(eq(readers.id, row.founder), isNull(readers.deletedAt)));
  const [hosted] = await q.select({ id: readAlongs.id }).from(readAlongs).where(eq(readAlongs.club, row.id)).limit(1);
  return {
    id: row.id,
    name: row.name,
    bookId: row.bookId,
    memberCount: members?.n ?? 0,
    ...(row.tagline !== null ? { tagline: row.tagline } : {}),
    week: row.week,
    due: row.due,
    founder: founder?.id ?? '',
    ...(row.meeting !== null ? { meeting: row.meeting } : {}),
    openToAnyone: row.openToAnyone,
    ...(hosted !== undefined ? { readAlongId: hosted.id } : {}),
  };
}

export function clubService(deps: ClubServiceDeps) {
  return (ctx: ServiceContext): Repositories['club'] => {
    const q = ctx.tx;
    const today = () => localDay(ctx.clock.now(), ctx.zone);

    async function clubRow(id: ClubId): Promise<ClubRow> {
      const [row] = await q.select().from(clubs).where(eq(clubs.id, id));
      if (row === undefined) throw new RepoError('not_found', `Club "${id}" was not found`);
      return row;
    }

    async function isMember(me: ReaderId, id: ClubId): Promise<boolean> {
      const [row] = await q
        .select({ c: clubMembers.club })
        .from(clubMembers)
        .where(and(eq(clubMembers.club, id), eq(clubMembers.reader, me)));
      return row !== undefined;
    }

    /** Joins a club: counted, its book onto Reading, and into the read-along it hosts. */
    async function joinClub(me: ReaderId, club: ClubRow): Promise<void> {
      const now = ctx.clock.now();
      await q.insert(clubMembers).values({ club: club.id, reader: me, joinedAt: now }).onConflictDoNothing();
      for (const r of await q.select({ id: readAlongs.id }).from(readAlongs).where(eq(readAlongs.club, club.id))) {
        await q.insert(readAlongMembers).values({ readAlong: r.id, reader: me }).onConflictDoNothing();
      }
      // a finished book stays where it is (Reference_Implementation `putOnReading`)
      const [finished] = await q
        .select({ b: shelfEntries.bookId })
        .from(shelfEntries)
        .where(and(eq(shelfEntries.reader, me), eq(shelfEntries.bookId, club.bookId), eq(shelfEntries.shelf, 'finished')));
      if (finished === undefined) {
        await putOnReading(q, me, club.bookId, today(), now);
        await q
          .delete(shelfEntries)
          .where(and(eq(shelfEntries.reader, me), eq(shelfEntries.bookId, club.bookId), eq(shelfEntries.shelf, 'upNext')));
      }
      const others = (await q.select({ r: clubMembers.reader }).from(clubMembers).where(eq(clubMembers.club, club.id)))
        .map((m) => m.r)
        .filter((r) => r !== me);
      if (others.length > 0) ctx.events.invalidate(others, ['club']);
      ctx.events.invalidate([me], ['club', 'shelf', 'catalogue']);
    }

    async function members(me: ReaderId, club: ClubRow): Promise<ClubMember[]> {
      const hidden = await blockedBetween(q, me);
      const rows = await q
        .select({ reader: clubMembers.reader })
        .from(clubMembers)
        .innerJoin(readers, eq(readers.id, clubMembers.reader))
        .where(and(eq(clubMembers.club, club.id), isNull(readers.deletedAt)))
        .orderBy(asc(clubMembers.joinedAt), asc(clubMembers.reader));
      const ids = rows.map((r) => r.reader).filter((id) => !hidden.has(id));
      const states = new Map(
        (
          await q
            .select({ reader: readingStates.reader, page: readingStates.furthestPage, last: readingStates.lastTurnAt })
            .from(readingStates)
            .where(and(eq(readingStates.bookId, club.bookId), inArray(readingStates.reader, ids.length > 0 ? ids : [''])))
        ).map((s) => [s.reader, s]),
      );
      const starts = await chapterStarts(q, club.bookId);
      const lead = Math.max(1, ...ids.map((id) => chapterOfPage(starts, states.get(id)?.page ?? 0)));
      const people = await readerSummaries(q, ids, me);
      const friends = new Set(await friendIds(q, me));
      const now = ctx.clock.now();
      return ids.flatMap((id): ClubMember[] => {
        const reader = people.get(id);
        if (reader === undefined) return [];
        const page = states.get(id)?.page ?? 0;
        const chapter = chapterOfPage(starts, page);
        const last = states.get(id)?.last ?? null;
        const quietDays = last === null ? null : Math.floor((now - last) / 86_400_000);
        const status: MemberStatus =
          id === club.founder
            ? { kind: 'founder' }
            : quietDays !== null && quietDays >= QUIET_DAYS
              ? { kind: 'quiet', days: quietDays }
              : lead - chapter >= BEHIND_CHAPTERS
                ? { kind: 'behind', chapters: lead - chapter }
                : { kind: 'onPace' };
        return [{ reader, chapter, page, status, friend: friends.has(id) }];
      });
    }

    /**
     * Each entry placed in the current text by the heading that opens it (Reference_Implementation): it
     * runs to the next dated heading, or to the next chapter when that comes first (a chapter-a-day
     * read-along has no dated headings).
     */
    async function placeEntries(bookId: string, entries: readonly ReadAlongEntry[]): Promise<ReadAlongEntry[]> {
      const book = await deps.texts(q, bookId);
      if (book === null) return entries.map((e) => ({ ...e }));
      const starts: number[] = [];
      let offset = 0;
      for (const p of book.paragraphs) {
        starts.push(offset);
        offset += p.length + PARAGRAPH_SEPARATOR.length;
      }
      const textEnd = Math.max(0, offset - PARAGRAPH_SEPARATOR.length);
      return entries.map((e) => {
        if (e.mark === undefined) return { ...e };
        const forms = markForms(e.mark);
        const i = book.paragraphs.findIndex((p) => forms.some((m) => p.slice(0, m.length + 2).includes(m)));
        if (i < 0) return { ...e };
        const at = starts[i] ?? 0;
        const next = book.paragraphs.findIndex((p, j) => j > i && DATED_HEADING.test(p));
        const dated = next < 0 ? textEnd : (starts[next] ?? textEnd);
        return { ...e, at, end: Math.min(dated, nextChapterStart(book.headings, at, textEnd)) };
      });
    }

    async function readAlongView(me: ReaderId, row: typeof readAlongs.$inferSelect): Promise<ReadAlong> {
      const [joined] = await q
        .select({ r: readAlongMembers.reader })
        .from(readAlongMembers)
        .where(and(eq(readAlongMembers.readAlong, row.id), eq(readAlongMembers.reader, me)));
      const host = row.club === null ? undefined : (await q.select().from(clubs).where(eq(clubs.id, row.club)))[0];
      const [hostCount] =
        host === undefined ? [{ n: 0 }] : await q.select({ n: count() }).from(clubMembers).where(eq(clubMembers.club, host.id));
      const read = new Set(
        (
          await q
            .select({ date: readAlongRead.date })
            .from(readAlongRead)
            .where(and(eq(readAlongRead.readAlong, row.id), eq(readAlongRead.reader, me)))
        ).map((r) => r.date),
      );
      const entries = (await placeEntries(row.bookId, row.entries)).map((e) => (read.has(e.date) ? { ...e, read: true } : e));
      return {
        id: row.id,
        bookId: row.bookId,
        title: row.title,
        description: row.description,
        startsOn: row.startsOn,
        joined: joined !== undefined,
        clubJoined: hostCount?.n ?? 0,
        ...(host !== undefined ? { clubId: host.id, clubName: host.name } : {}),
        entries,
      };
    }

    async function readAlongRow(id: ReadAlongId) {
      const [row] = await q.select().from(readAlongs).where(eq(readAlongs.id, id));
      if (row === undefined) throw new RepoError('not_found', `Read-along "${id}" was not found`);
      return row;
    }

    /** A joined read-along runs until its last entry's date, and while any entry due is unread. */
    const stillRunning = (r: ReadAlong, day: ISODate) => {
      const last = r.entries.at(-1)?.date ?? r.startsOn;
      return r.startsOn <= day && (last >= day || r.entries.some((e) => e.date <= day && e.read !== true));
    };

    return {
      async listMine(): Promise<Club[]> {
        const me = requireReader(ctx);
        const rows = await q
          .select({ club: clubs })
          .from(clubMembers)
          .innerJoin(clubs, eq(clubs.id, clubMembers.club))
          .where(eq(clubMembers.reader, me))
          .orderBy(asc(clubMembers.joinedAt), asc(clubs.id));
        const out: Club[] = [];
        for (const r of rows) out.push(await toClub(q, r.club));
        return out;
      },

      async get(id: ClubId): Promise<ClubDetail> {
        const me = requireReader(ctx);
        const club = await clubRow(id);
        const list = await members(me, club);
        // the club's notes are its members' (the Reference_Implementation's device check)
        const memberIds = new Set([me, ...list.map((m) => m.reader.id)]);
        const all = await noteService(ctx).forBook(club.bookId);
        const notes = { ...all, shown: all.shown.filter((v) => memberIds.has(v.note.author)) };
        const [mine] = await q
          .select({ notify: clubMembers.notifyNewNotes })
          .from(clubMembers)
          .where(and(eq(clubMembers.club, id), eq(clubMembers.reader, me)));
        return {
          club: await toClub(q, club),
          members: list,
          chapterPages: await chapterStarts(q, club.bookId),
          notes,
          notifyNewNotes: mine?.notify ?? false,
        };
      },

      async listOpen(): Promise<Club[]> {
        const me = requireReader(ctx);
        // open clubs of the reader's own world: a Demo_World's are its own (services/demo.ts)
        const world = await worldOf(q, me);
        const rows = await q
          .select()
          .from(clubs)
          .where(and(eq(clubs.openToAnyone, true), eq(clubs.world, world)))
          .orderBy(asc(clubs.createdAt), asc(clubs.id));
        const out: Club[] = [];
        for (const r of rows) if (!(await isMember(me, r.id))) out.push(await toClub(q, r));
        return out;
      },

      async join(id: ClubId): Promise<Club> {
        const me = requireReader(ctx);
        const club = await clubRow(id);
        if (!(await isMember(me, id))) {
          if (!club.openToAnyone) throw new RepoError('conflict', `Club "${id}" is not open to join`);
          await joinClub(me, club);
        }
        return toClub(q, club);
      },

      async leave(id: ClubId): Promise<void> {
        const me = requireReader(ctx);
        await clubRow(id);
        if (!(await isMember(me, id))) throw new RepoError('not_found', `The reader is not in club "${id}"`);
        await q.delete(clubMembers).where(and(eq(clubMembers.club, id), eq(clubMembers.reader, me)));
        // leaving the host club leaves its read-along
        const hosted = (await q.select({ id: readAlongs.id }).from(readAlongs).where(eq(readAlongs.club, id))).map((r) => r.id);
        if (hosted.length > 0)
          await q.delete(readAlongMembers).where(and(eq(readAlongMembers.reader, me), inArray(readAlongMembers.readAlong, hosted)));
        ctx.events.invalidate([me], ['club']);
      },

      async create(input: NewClub): Promise<Club> {
        const me = requireReader(ctx);
        const name = input.name.trim();
        if (name.length === 0) throw new RepoError('invalid_input', 'A club needs a name');
        await requireBook(q, input.bookId);
        const invited = [...new Set(input.readers)].filter((r) => r !== me);
        if (invited.length === 0) throw new RepoError('invalid_input', 'A club needs a reader');
        const found = await q.select({ id: readers.id }).from(readers).where(inArray(readers.id, invited));
        if (found.length !== invited.length) throw new RepoError('not_found', 'A chosen reader was not found');
        const now = ctx.clock.now();
        const lines = NEW_CLUB_LINES[input.pace];
        const place = input.meetingPlace?.trim();
        const row: ClubRow = {
          id: newId('club'),
          name,
          bookId: input.bookId,
          tagline: null,
          week: lines.week,
          due: { kind: 'note', text: lines.due },
          founder: me,
          meeting: place ? { place: { name: place } } : null,
          openToAnyone: input.openToAnyone,
          createdAt: now,
          world: await worldOf(q, me),
        };
        await q.insert(clubs).values(row);
        // as the seeded club the reader is in, a new club tells its founder about new notes
        await q.insert(clubMembers).values({ club: row.id, reader: me, joinedAt: now, notifyNewNotes: true });
        await q.insert(clubMembers).values(invited.map((reader, i) => ({ club: row.id, reader, joinedAt: now + i + 1 })));
        ctx.events.invalidate(invited, ['club', 'friend']);
        ctx.events.invalidate([me], ['club', 'place']);
        return toClub(q, row);
      },

      async setNotifyNewNotes(id: ClubId, on: boolean): Promise<void> {
        const me = requireReader(ctx);
        await clubRow(id);
        if (!(await isMember(me, id))) throw new RepoError('not_found', `The reader is not in club "${id}"`);
        await q
          .update(clubMembers)
          .set({ notifyNewNotes: on })
          .where(and(eq(clubMembers.club, id), eq(clubMembers.reader, me)));
        ctx.events.invalidate([me], ['club']);
      },

      async getReadAlong(id: ReadAlongId): Promise<ReadAlong> {
        return readAlongView(requireReader(ctx), await readAlongRow(id));
      },

      async nextReadAlong(): Promise<ReadAlong | null> {
        const me = requireReader(ctx);
        const day = today();
        const views: ReadAlong[] = [];
        const world = await worldOf(q, me);
        for (const r of await q
          .select()
          .from(readAlongs)
          .where(eq(readAlongs.world, world))
          .orderBy(asc(readAlongs.startsOn), asc(readAlongs.id)))
          views.push(await readAlongView(me, r));
        // a joined read-along that is running keeps its place on Today once it starts
        const running = views.filter((r) => r.joined && stillRunning(r, day));
        const upcoming = views.filter((r) => r.startsOn >= day);
        return running[0] ?? upcoming[0] ?? null;
      },

      async joinReadAlong(id: ReadAlongId): Promise<ReadAlong> {
        const me = requireReader(ctx);
        const row = await readAlongRow(id);
        await q.insert(readAlongMembers).values({ readAlong: id, reader: me }).onConflictDoNothing();
        if (row.club !== null) await joinClub(me, await clubRow(row.club));
        else await putOnReading(q, me, row.bookId, today(), ctx.clock.now());
        ctx.events.invalidate([me], ['club', 'shelf']);
        return readAlongView(me, row);
      },

      async mates(): Promise<ReaderSummary[]> {
        const me = requireReader(ctx);
        const friends = new Set(await friendIds(q, me));
        const hidden = await blockedBetween(q, me);
        const mine = (
          await q.select({ c: clubMembers.club }).from(clubMembers).where(eq(clubMembers.reader, me)).orderBy(asc(clubMembers.joinedAt))
        ).map((r) => r.c);
        const seen = new Set<ReaderId>([me]);
        const ids: ReaderId[] = [];
        for (const club of mine) {
          const rows = await q
            .select({ r: clubMembers.reader })
            .from(clubMembers)
            .innerJoin(readers, eq(readers.id, clubMembers.reader))
            .where(and(eq(clubMembers.club, club), isNull(readers.deletedAt)))
            .orderBy(asc(clubMembers.joinedAt), asc(clubMembers.reader));
          for (const { r } of rows) {
            if (seen.has(r) || friends.has(r) || hidden.has(r)) continue;
            seen.add(r);
            ids.push(r);
          }
        }
        const people = await readerSummaries(q, ids, me);
        return ids.flatMap((id) => {
          const p = people.get(id);
          return p === undefined ? [] : [p];
        });
      },

      async markEntryRead(id: ReadAlongId, date: ISODate): Promise<ReadAlong> {
        const me = requireReader(ctx);
        const row = await readAlongRow(id);
        if (!row.entries.some((e) => e.date === date)) throw new RepoError('not_found', `An entry on ${date} was not found`);
        await q.insert(readAlongRead).values({ readAlong: id, reader: me, date }).onConflictDoNothing();
        ctx.events.invalidate([me], ['club', 'seal']);
        return readAlongView(me, row);
      },
    };
  };
}
