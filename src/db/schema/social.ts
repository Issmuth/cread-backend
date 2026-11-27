/** Friends, requests, invite links, the feed, kudos and nudges (Requirement 20). */
import type { FeedEvent } from '@core/domain';
import { index, integer, jsonb, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';

import { id, instant, isoDate } from './columns';
import { readers } from './readers';

const reader = (name: string) =>
  id(name)
    .notNull()
    .references(() => readers.id, { onDelete: 'cascade' });

/** Each friendship once, with `a` the lower id. */
export const friendships = pgTable(
  'friendships',
  {
    a: reader('a'),
    b: reader('b'),
    since: instant('since').notNull(),
  },
  (t) => [primaryKey({ columns: [t.a, t.b] }), index('friendships_b').on(t.b)],
);

export const friendRequests = pgTable(
  'friend_requests',
  {
    id: id('id').primaryKey(),
    from: reader('from'),
    to: reader('to'),
    at: instant('at').notNull(),
    state: text('state').$type<'open' | 'accepted' | 'declined'>().notNull(),
  },
  (t) => [index('friend_requests_to_state').on(t.to, t.state), index('friend_requests_from').on(t.from)],
);

/** `cread://invite/{code}` links (Requirement 20.5). */
export const inviteCodes = pgTable('invite_codes', {
  code: text('code').primaryKey(),
  reader: reader('reader'),
  at: instant('at').notNull(),
});

export const feedItems = pgTable(
  'feed_items',
  {
    id: id('id').primaryKey(),
    actor: reader('actor'),
    event: jsonb('event').$type<FeedEvent>().notNull(),
    pagesToday: integer('pages_today'),
    at: instant('at').notNull(),
  },
  (t) => [index('feed_items_actor_at').on(t.actor, t.at)],
);

export const feedKudos = pgTable(
  'feed_kudos',
  {
    item: id('item')
      .notNull()
      .references(() => feedItems.id, { onDelete: 'cascade' }),
    reader: reader('reader'),
  },
  (t) => [primaryKey({ columns: [t.item, t.reader] })],
);

/** One nudge per sender, receiver and Local_Day (Requirement 20.4). */
export const nudges = pgTable(
  'nudges',
  {
    from: reader('from'),
    to: reader('to'),
    day: isoDate('day').notNull(),
    bookId: id('book_id'),
  },
  (t) => [primaryKey({ columns: [t.from, t.to, t.day] })],
);
