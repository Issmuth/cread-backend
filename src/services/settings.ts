/** SettingsRepo (Requirement 26.1; UI Requirement 63), ported from `vendor/cread/src/data/mock/repos/settings.ts`. */
import type { Repositories } from '@core/data/repositories';
import type { AccountSettings, NotificationSettings, PrivacySettings } from '@core/domain';

import { DEFAULT_NOTIFICATIONS, DEFAULT_PRIVACY, readSettings, writeSettings } from '../db/queries/settings';
import { friendIds } from '../db/queries/social';
import { RepoError } from '../rpc/errors';
import type { ServiceContext } from './context';
import { requireReader } from './profile';

export function settingsService(ctx: ServiceContext): Repositories['settings'] {
  const q = ctx.tx;
  return {
    get: () => readSettings(q, requireReader(ctx)),

    async setPrivacy(key: keyof PrivacySettings, on: boolean): Promise<AccountSettings> {
      const me = requireReader(ctx);
      if (!(key in DEFAULT_PRIVACY)) throw new RepoError('invalid_input', `Unknown privacy setting "${String(key)}"`);
      const current = await readSettings(q, me);
      const next = { ...current, privacy: { ...current.privacy, [key]: on } };
      await writeSettings(q, me, next);
      // what friends and league mates see of the reader changes with it
      const friends = await friendIds(q, me);
      if (friends.length > 0) ctx.events.invalidate(friends, ['reading', 'league', 'exchange', 'checkpoint']);
      ctx.events.invalidate([me], ['settings', 'checkpoint']);
      return next;
    },

    async setNotification(key: keyof NotificationSettings, on: boolean): Promise<AccountSettings> {
      const me = requireReader(ctx);
      if (!(key in DEFAULT_NOTIFICATIONS)) throw new RepoError('invalid_input', `Unknown notification setting "${String(key)}"`);
      const current = await readSettings(q, me);
      const next = { ...current, notifications: { ...current.notifications, [key]: on } };
      await writeSettings(q, me, next);
      ctx.events.invalidate([me], ['settings']);
      return next;
    },
  };
}
