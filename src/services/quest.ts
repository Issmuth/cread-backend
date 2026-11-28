/**
 * QuestRepo (Requirement 16; UI Requirement 29), ported from the Reference_Implementation
 * (`vendor/cread/src/data/mock/repos/quest.ts`): the daily quests since the reader's local midnight, the
 * week's hunt, and the month quest of 300 pages, all counted in the reader's zone.
 */
import type { Repositories } from '@core/data/repositories';
import type { HuntLineId, QuestBoard, WeeklyHunt } from '@core/domain';
import { and, eq, gte, lt, sql } from 'drizzle-orm';

import { huntView, weekHunt, weekOf } from '../db/queries/hunt';
import { dailyQuests, localDayBounds } from '../db/queries/quests';
import { huntFound, pageLog } from '../db/schema';
import { RepoError } from '../rpc/errors';
import type { ServiceContext } from './context';
import { requireReader } from './profile';
import { localDay } from './zone';

/** "Read 300 pages in {Month}" (UI 29.3). */
export const MONTH_QUEST_PAGES = 300;

export function questService(ctx: ServiceContext): Repositories['quest'] {
  const q = ctx.tx;
  return {
    async getBoard(): Promise<QuestBoard> {
      const me = requireReader(ctx);
      const now = ctx.clock.now();
      const today = localDay(now, ctx.zone);
      // the reader's calendar month, as a range of Local_Days
      const monthStart = `${today.slice(0, 7)}-01`;
      const [y, m] = today.split('-').map(Number) as [number, number];
      const nextMonth = `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-01`;
      const [month] = await q
        .select({ n: sql<number>`coalesce(sum(${pageLog.pages}), 0)::int` })
        .from(pageLog)
        .where(and(eq(pageLog.reader, me), gte(pageLog.day, monthStart), lt(pageLog.day, nextMonth)));
      return {
        daily: await dailyQuests(q, me, now, ctx.zone, ctx.dailyGoal),
        hunt: await huntView(q, me, weekOf(today), localDayBounds(now, ctx.zone)[0]),
        month: { pagesRead: month?.n ?? 0, target: MONTH_QUEST_PAGES },
      };
    },

    async markHuntLineFound(id: HuntLineId): Promise<WeeklyHunt> {
      const me = requireReader(ctx);
      const now = ctx.clock.now();
      const week = weekOf(localDay(now, ctx.zone));
      const lines = await weekHunt(q, week);
      if (!lines.some((l) => l.id === id)) throw new RepoError('not_found', `Hunt line "${id}" is not in this week's hunt`);
      await q.insert(huntFound).values({ reader: me, line: id, at: now }).onConflictDoNothing();
      ctx.events.invalidate([me], ['quest']);
      return huntView(q, me, week, localDayBounds(now, ctx.zone)[0]);
    },
  };
}
