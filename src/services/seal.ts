/** SealRepo (Requirement 24; UI Requirement 62): the 24 seals with the reader's progress, pressed once. */
import type { Repositories } from '@core/data/repositories';
import type { Seal } from '@core/domain';

import { computeSeals } from '../db/queries/seals';
import type { ServiceContext } from './context';
import { requireReader } from './profile';
import { localDay } from './zone';

export function sealService(ctx: ServiceContext): Repositories['seal'] {
  return {
    async list(): Promise<Seal[]> {
      const me = requireReader(ctx);
      const { seals, pressedNow } = await computeSeals(ctx.tx, me, localDay(ctx.clock.now(), ctx.zone));
      // the Reference_Implementation writes no Inbox_Item or Feed_Item for a seal (Requirement 24.2)
      if (pressedNow.length > 0) ctx.events.invalidate([me], ['seal', 'profile']);
      return seals;
    },
  };
}
