/**
 * WordRepo (Requirement 18; UI Requirements 38.1 to 38.4, 46), ported from the Reference_Implementation
 * (`vendor/cread/src/data/mock/repos/word.ts`): the dictionary (the Prototype's entries until a dataset is
 * chosen, open question 2, decision I59), and saved words due by the Shared_Core's Word_Scheduler: saved
 * for the next day, then as each rating says, all on the reader's Local_Day. Words compare trimmed and
 * ignoring case.
 */
import type { Repositories } from '@core/data/repositories';
import type { BookId, DictionaryEntry, SavedWord, WordRating } from '@core/domain';
import { nextDue } from '@core/engines/wordScheduler';
import { and, asc, eq } from 'drizzle-orm';

import { requireBook } from '../db/queries/shelves';
import { dictionary, savedWords } from '../db/schema';
import { RepoError } from '../rpc/errors';
import type { ServiceContext } from './context';
import { requireReader } from './profile';
import { localDay } from './zone';

const key = (word: string): string => word.trim().toLowerCase();

type SavedRow = typeof savedWords.$inferSelect;
const asSaved = (r: SavedRow): SavedWord => ({ word: r.word, bookId: r.bookId, page: r.page, savedOn: r.savedOn, due: r.due });

export function wordService(ctx: ServiceContext): Repositories['word'] {
  const q = ctx.tx;
  const today = () => localDay(ctx.clock.now(), ctx.zone);

  async function savedRow(me: string, word: string): Promise<SavedRow | undefined> {
    const [row] = await q
      .select()
      .from(savedWords)
      .where(and(eq(savedWords.reader, me), eq(savedWords.word, key(word))));
    return row;
  }

  return {
    async dictionary(): Promise<DictionaryEntry[]> {
      return q
        .select({ word: dictionary.word, pos: dictionary.pos, definition: dictionary.definition, context: dictionary.context })
        .from(dictionary)
        .orderBy(asc(dictionary.word));
    },

    async lookup(word: string): Promise<DictionaryEntry> {
      const [row] = await q
        .select({ word: dictionary.word, pos: dictionary.pos, definition: dictionary.definition, context: dictionary.context })
        .from(dictionary)
        .where(eq(dictionary.word, key(word)));
      if (row === undefined) throw new RepoError('not_found', `Dictionary entry "${word}" was not found`);
      return row;
    },

    async listSaved(): Promise<SavedWord[]> {
      const me = requireReader(ctx);
      return (
        await q.select().from(savedWords).where(eq(savedWords.reader, me)).orderBy(asc(savedWords.savedOn), asc(savedWords.word))
      ).map(asSaved);
    },

    async save(word: string, bookId: BookId, page: number): Promise<SavedWord> {
      const me = requireReader(ctx);
      const wanted = key(word);
      if (wanted.length === 0) throw new RepoError('invalid_input', 'No word to save');
      if (!Number.isInteger(page) || page < 1) throw new RepoError('invalid_input', 'A word is saved from a page from 1');
      await requireBook(q, bookId);
      if ((await savedRow(me, wanted)) !== undefined) throw new RepoError('conflict', `"${wanted}" is already saved`);
      const day = today();
      const row: SavedRow = {
        reader: me,
        word: wanted,
        bookId,
        page,
        savedOn: day,
        due: nextDue('saved', day),
        rating: 'saved',
        ratedOn: day,
      };
      await q.insert(savedWords).values(row);
      ctx.events.invalidate([me], ['word', 'profile', 'seal']);
      return asSaved(row);
    },

    async remove(word: string): Promise<void> {
      const me = requireReader(ctx);
      await q.delete(savedWords).where(and(eq(savedWords.reader, me), eq(savedWords.word, key(word))));
      ctx.events.invalidate([me], ['word', 'profile', 'seal']);
    },

    async rate(word: string, rating: Exclude<WordRating, 'saved'>): Promise<SavedWord> {
      const me = requireReader(ctx);
      const saved = await savedRow(me, word);
      if (saved === undefined) throw new RepoError('not_found', `Saved word "${word}" was not found`);
      const day = today();
      const next = { due: nextDue(rating, day), rating, ratedOn: day };
      await q
        .update(savedWords)
        .set(next)
        .where(and(eq(savedWords.reader, me), eq(savedWords.word, saved.word)));
      ctx.events.invalidate([me], ['word', 'profile']);
      return asSaved({ ...saved, ...next });
    },
  };
}
