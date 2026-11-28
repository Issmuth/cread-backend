/**
 * What each push says and opens (Requirement 29.2; decision I67), and the notification setting that lets it
 * go (Requirement 26.2). Kinds the Settings_Screen has no switch for (race invitations, read-along entries,
 * Daily parts, which the reader turned on per book) always go. The daily reminder is the phone's own
 * local notification and has no kind here (Requirement 29.4).
 */
import type { NotificationSettings } from '@core/domain';

import type { PushTarget } from './service';

export type PushKind =
  | 'nudge'
  | 'friend_request'
  | 'race_invite'
  | 'checkpoint_set'
  | 'swap_request'
  | 'swap_agreed'
  | 'swap_declined'
  | 'swap_called_off'
  | 'chat_message'
  | 'chat_proposal'
  | 'chat_agreed'
  | 'read_along_entry'
  | 'daily_part';

/** The setting each kind needs on; null for a kind with no switch. */
export const SETTING_OF: Readonly<Record<PushKind, keyof NotificationSettings | null>> = {
  nudge: 'nudges',
  friend_request: 'nudges',
  race_invite: null,
  checkpoint_set: 'checkpoints',
  swap_request: 'swaps',
  swap_agreed: 'swaps',
  swap_declined: 'swaps',
  swap_called_off: 'swaps',
  chat_message: 'swaps',
  chat_proposal: 'swaps',
  chat_agreed: 'swaps',
  read_along_entry: null,
  daily_part: null,
};

export const isPushKind = (kind: unknown): kind is PushKind => typeof kind === 'string' && Object.hasOwn(SETTING_OF, kind);

/** What a push-send job carries, with the names the sender looked up. */
export interface PushFacts {
  readonly kind: PushKind;
  /** The sender's name, when someone sent it. */
  readonly from: string;
  /** The book's title, when it is about a book. */
  readonly title: string;
  readonly data: Readonly<Record<string, unknown>>;
}

export interface Notification {
  readonly title: string;
  readonly body: string;
  readonly data: PushTarget;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export function notificationOf({ kind, from, title, data }: PushFacts): Notification {
  const swap = { swap: str(data.swapId) };
  switch (kind) {
    case 'nudge':
      return { title: 'Cread', body: `${from} nudged you.`, data: { screen: 'inbox', params: {} } };
    case 'friend_request':
      return { title: 'Cread', body: `${from} wants to be friends.`, data: { screen: 'inbox', params: {} } };
    case 'race_invite':
      return { title: 'Race', body: `${from} invites you to race ${title}.`, data: { screen: 'inbox', params: {} } };
    case 'checkpoint_set':
      return {
        title: 'Checkpoint',
        body: `${from} set a Checkpoint in ${title}.`,
        data: { screen: 'reader', params: { book: str(data.bookId) } },
      };
    case 'swap_request':
      return {
        title: 'Swap',
        body: `${from} asks to swap for your paper ${title}.`,
        data: { screen: 'swapoffer', params: { request: str(data.requestId) } },
      };
    case 'swap_agreed':
      return { title: 'Swap', body: `${from} agreed to swap.`, data: { screen: 'swapchat', params: swap } };
    case 'swap_declined':
      return { title: 'Swap', body: `${from} said no to the swap.`, data: { screen: 'exchange', params: {} } };
    case 'swap_called_off':
      return { title: 'Swap', body: `${from} called the swap off.`, data: { screen: 'swapdone', params: swap } };
    case 'chat_message':
      return { title: from, body: 'Sent you a message.', data: { screen: 'swapchat', params: swap } };
    case 'chat_proposal':
      return { title: from, body: 'Proposed a meet-up.', data: { screen: 'swapchat', params: { ...swap, meet: '1' } } };
    case 'chat_agreed':
      return { title: from, body: 'Agreed the meet-up.', data: { screen: 'swapchat', params: { ...swap, meet: '1' } } };
    case 'read_along_entry':
      return {
        title: "Read-along · today's entry",
        body: title,
        data: { screen: 'readalong', params: { readalong: str(data.readAlongId) } },
      };
    case 'daily_part':
      // the app's own wording (`dailyPart.notifyBody`): a morning notification
      return {
        title: 'Cread',
        body: `Today's part of ${title} is waiting.`,
        data: { screen: 'reader', params: { book: str(data.bookId) } },
      };
  }
}
