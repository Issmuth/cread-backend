/**
 * A reader's privacy and notification settings (Requirement 26; UI Requirement 63), with the defaults a new
 * reader starts from (the Prototype's switches: every privacy switch on, every notification but kudos on).
 */
import type { AccountSettings, NotificationSettings, PrivacySettings, ReaderId } from '@core/domain';
import { eq } from 'drizzle-orm';

import { settings } from '../schema';
import type { Executor } from './streak';

export const DEFAULT_PRIVACY: PrivacySettings = {
  showPageToFriends: true,
  friendsSetCheckpoints: true,
  appearInLeague: true,
  showPaperShelf: true,
};
export const DEFAULT_NOTIFICATIONS: NotificationSettings = { nudges: true, checkpoints: true, kudos: false, swaps: true };

export async function readSettings(q: Executor, reader: ReaderId): Promise<AccountSettings> {
  const [row] = await q
    .select({ privacy: settings.privacy, notifications: settings.notifications })
    .from(settings)
    .where(eq(settings.reader, reader));
  return { privacy: { ...DEFAULT_PRIVACY, ...row?.privacy }, notifications: { ...DEFAULT_NOTIFICATIONS, ...row?.notifications } };
}

export async function writeSettings(q: Executor, reader: ReaderId, next: AccountSettings): Promise<void> {
  await q
    .insert(settings)
    .values({ reader, privacy: next.privacy, notifications: next.notifications })
    .onConflictDoUpdate({ target: settings.reader, set: { privacy: next.privacy, notifications: next.notifications } });
}
