/**
 * LeagueRepo (Requirements 14.2 to 14.4; UI Requirements 27.1, 49.5): this week's global ranking, as the
 * Reference_Implementation (`vendor/cread/src/data/mock/repos/league.ts`) serves it. Like the mock's lazy
 * close, the first league read after a week the reader was ranked in ended closes it (the Worker closes
 * the rest).
 */
import type { Repositories } from '@core/data/repositories';
import type { League, LeagueStanding } from '@core/domain';
import { eq } from 'drizzle-orm';

import { leagueStanding, leagueView } from '../db/queries/league';
import { leagueResults } from '../db/schema';
import { closeReadersWeek } from '../rules/weekClose';
import type { ServiceContext } from './context';
import { requireReader } from './profile';

export function leagueService(ctx: ServiceContext): Repositories['league'] {
  const q = ctx.tx;
  const current = async () => {
    const me = requireReader(ctx);
    if (await closeReadersWeek(q, me, ctx.clock.now())) ctx.events.invalidate([me], ['league', 'inbox', 'profile']);
    return me;
  };
  return {
    async getStanding(): Promise<LeagueStanding> {
      return leagueStanding(q, await current(), ctx.clock.now());
    },

    async getLeague(): Promise<League> {
      return leagueView(q, await current(), ctx.clock.now());
    },

    async dismissWeekResult(): Promise<void> {
      const me = requireReader(ctx);
      await q.update(leagueResults).set({ dismissed: true }).where(eq(leagueResults.reader, me));
      ctx.events.invalidate([me], ['league']);
    },
  };
}
