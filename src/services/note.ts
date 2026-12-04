/**
 * NoteRepo (Requirements 17, 31.2, 31.3; UI Requirements 38.5, 50.4, 51), ported from the
 * Reference_Implementation (`vendor/cread/src/data/mock/repos/note.ts`): a note shows only to readers in
 * its audience who have reached its page (or finished the book, for a last-page note), by the Shared_Core's
 * `partitionNotes`; the rest of the audience's notes are counted as waiting. Notes by readers blocked
 * either way, or deleted, are left out. Kudos are once per reader and note; a reader leaves at most 30
 * notes an hour.
 */
import type { Repositories } from '@core/data/repositories';
import type { BookId, Kudos, NewNote, Note, NoteId, NotesForReader, ReaderId } from '@core/domain';
import { partitionNotes, type NoteReader } from '@core/engines/noteVisibility';
import { and, count, desc, eq, gte, inArray, isNull } from 'drizzle-orm';

import { chapterOfPage, chapterStarts } from '../db/queries/chapters';
import { readerSummaries, worldOf } from '../db/queries/readers';
import { requireBook } from '../db/queries/shelves';
import { blockedBetween, friendIds } from '../db/queries/social';
import type { Executor } from '../db/queries/streak';
import { clubMembers, clubs, noteKudos, notes, raceReaders, races, readers, readingStates, shelfEntries } from '../db/schema';
import { RepoError } from '../rpc/errors';
import { newId } from '../shared/ids';
import type { ServiceContext } from './context';
import { requireReader } from './profile';

/** Notes a reader may leave in an hour (Requirement 31.2). */
export const NOTES_PER_HOUR = 30;

type NoteRow = typeof notes.$inferSelect;

const asNote = (r: NoteRow): Note => ({
  id: r.id,
  bookId: r.bookId,
  page: r.page,
  author: r.author,
  audience: r.audience,
  text: r.text,
  ...(r.lastPage ? { lastPage: true } : {}),
  createdAt: r.createdAt,
});

/** The facts about a reader that decide which notes of a book they see (Reference_Implementation `userNoteReader`). */
export async function noteReader(q: Executor, me: ReaderId, bookId: BookId): Promise<NoteReader> {
  const myClubs = await q
    .select({ club: clubMembers.club })
    .from(clubMembers)
    .innerJoin(clubs, eq(clubs.id, clubMembers.club))
    .where(and(eq(clubMembers.reader, me), eq(clubs.bookId, bookId)));
  const clubmates =
    myClubs.length === 0
      ? []
      : (
          await q
            .selectDistinct({ id: clubMembers.reader })
            .from(clubMembers)
            .where(
              inArray(
                clubMembers.club,
                myClubs.map((c) => c.club),
              ),
            )
        )
          .map((r) => r.id)
          .filter((id) => id !== me);
  const myRaces = await q
    .select({ race: raceReaders.race })
    .from(raceReaders)
    .innerJoin(races, eq(races.id, raceReaders.race))
    .where(and(eq(raceReaders.reader, me), eq(raceReaders.joined, true), eq(races.bookId, bookId)));
  const racers =
    myRaces.length === 0
      ? []
      : (
          await q
            .selectDistinct({ id: raceReaders.reader })
            .from(raceReaders)
            .where(
              and(
                inArray(
                  raceReaders.race,
                  myRaces.map((r) => r.race),
                ),
                eq(raceReaders.joined, true),
              ),
            )
        )
          .map((r) => r.id)
          .filter((id) => id !== me);
  const [state] = await q
    .select({ furthest: readingStates.furthestPage })
    .from(readingStates)
    .where(and(eq(readingStates.reader, me), eq(readingStates.bookId, bookId)));
  const [done] = await q
    .select({ id: shelfEntries.bookId })
    .from(shelfEntries)
    .where(and(eq(shelfEntries.reader, me), eq(shelfEntries.bookId, bookId), eq(shelfEntries.shelf, 'finished')));
  return {
    id: me,
    friends: await friendIds(q, me),
    clubmates: { [bookId]: clubmates },
    racers: { [bookId]: racers },
    furthest: { [bookId]: state?.furthest ?? 0 },
    finished: done === undefined ? [] : [bookId],
  };
}

export function noteService(ctx: ServiceContext): Repositories['note'] {
  const q = ctx.tx;

  /** The book's notes a reader could ever see: not by blocked or deleted readers, newest first. */
  async function candidates(me: ReaderId, bookId: BookId): Promise<NoteRow[]> {
    const hidden = await blockedBetween(q, me);
    const rows = await q
      .select({ note: notes })
      .from(notes)
      .innerJoin(readers, eq(readers.id, notes.author))
      .where(and(eq(notes.bookId, bookId), isNull(readers.deletedAt), eq(readers.world, await worldOf(q, me))))
      .orderBy(desc(notes.createdAt), desc(notes.id));
    return rows.map((r) => r.note).filter((n) => !hidden.has(n.author));
  }

  async function kudosOf(me: ReaderId, id: NoteId): Promise<Kudos> {
    const [all] = await q.select({ n: count() }).from(noteKudos).where(eq(noteKudos.note, id));
    const [mine] = await q
      .select({ n: count() })
      .from(noteKudos)
      .where(and(eq(noteKudos.note, id), eq(noteKudos.reader, me)));
    return { count: all?.n ?? 0, given: (mine?.n ?? 0) > 0 };
  }

  return {
    async forBook(bookId: BookId): Promise<NotesForReader> {
      const me = requireReader(ctx);
      await requireBook(q, bookId);
      const { shown, waiting } = partitionNotes(await candidates(me, bookId), await noteReader(q, me, bookId));
      const starts = await chapterStarts(q, bookId);
      const people = await readerSummaries(
        q,
        shown.map((n) => n.author),
        me,
      );
      const first = waiting.reduce<NoteRow | undefined>((low, n) => (low === undefined || n.page < low.page ? n : low), undefined);
      const views = [];
      for (const n of shown) {
        const writer = people.get(n.author);
        if (writer !== undefined)
          views.push({ note: asNote(n), writer, chapter: chapterOfPage(starts, n.page), kudos: await kudosOf(me, n.id) });
      }
      return {
        shown: views,
        waiting: waiting.length,
        ...(first !== undefined ? { waitingChapter: chapterOfPage(starts, first.page) } : {}),
      };
    },

    async add(note: NewNote): Promise<Note> {
      const me = requireReader(ctx);
      const text = note.text.trim();
      if (text.length === 0) throw new RepoError('invalid_input', 'A note needs some text');
      const book = await requireBook(q, note.bookId);
      if (!Number.isInteger(note.page) || note.page < 1 || note.page > book.pages)
        throw new RepoError('invalid_input', `A note goes on a page from 1 to ${book.pages}`);
      const now = ctx.clock.now();
      const [recent] = await q
        .select({ n: count() })
        .from(notes)
        .where(and(eq(notes.author, me), gte(notes.createdAt, now - 3_600_000)));
      if ((recent?.n ?? 0) >= NOTES_PER_HOUR) throw new RepoError('limit_reached', 'Too many notes this hour');
      // a club note belongs to the reader's club reading the book
      const [club] =
        note.audience === 'club'
          ? await q
              .select({ id: clubs.id })
              .from(clubMembers)
              .innerJoin(clubs, eq(clubs.id, clubMembers.club))
              .where(and(eq(clubMembers.reader, me), eq(clubs.bookId, note.bookId)))
              .limit(1)
          : [];
      const row: NoteRow = {
        id: newId('note'),
        bookId: note.bookId,
        page: note.page,
        author: me,
        audience: note.audience,
        club: club?.id ?? null,
        text,
        lastPage: note.lastPage === true,
        createdAt: now,
      };
      await q.insert(notes).values(row);
      const reader = await noteReader(q, me, note.bookId);
      const audience = [...new Set([...reader.friends, ...(reader.clubmates[note.bookId] ?? []), ...(reader.racers[note.bookId] ?? [])])];
      if (audience.length > 0) ctx.events.invalidate(audience, ['note']);
      ctx.events.invalidate([me], ['note', 'seal']);
      return asNote(row);
    },

    async setKudos(id: NoteId, given: boolean): Promise<Kudos> {
      const me = requireReader(ctx);
      const [row] = await q.select().from(notes).where(eq(notes.id, id));
      if (row === undefined) throw new RepoError('not_found', `Note "${id}" was not found`);
      // only a note the reader is shown can be given kudos
      const { shown } = partitionNotes(await candidates(me, row.bookId), await noteReader(q, me, row.bookId));
      if (!shown.some((n) => n.id === id)) throw new RepoError('not_found', `Note "${id}" was not found`);
      if (given) await q.insert(noteKudos).values({ note: id, reader: me }).onConflictDoNothing();
      else await q.delete(noteKudos).where(and(eq(noteKudos.note, id), eq(noteKudos.reader, me)));
      ctx.events.invalidate([me], ['note', 'seal']);
      ctx.events.invalidate([row.author], ['note']);
      return kudosOf(me, id);
    },
  };
}
