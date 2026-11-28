import type { Club, ClubDetail, ReadAlong } from '@core/domain';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { clubMembers, clubs, friendships, readAlongs, readingStates } from '../../src/db/schema';
import { testApi, type TestApi } from '../support/api';
import { DEMO_NOW } from '../support/context';
import { openTestDb, truncateAll, type TestDb } from '../support/db';
import { friendshipRow, insertBook, publishCrime } from '../support/fixtures';

let test: TestDb;
let api: TestApi;
const t: Record<string, string> = {};
const id: Record<string, string> = {};

const readerOf = async (token: string) =>
  (await api.auth.api.getSession({ headers: new Headers({ authorization: `Bearer ${token}` }) }))?.user.id ?? '';

beforeAll(async () => {
  test = await openTestDb();
  api = testApi(test);
});
afterAll(async () => {
  await test.close();
});
beforeEach(async () => {
  await truncateAll(test);
  await api.reset();
  await publishCrime(test);
  await insertBook(test, 'dracula', { pages: 418 });
  for (const name of ['ada', 'bo', 'cy']) {
    t[name] = await api.signUp(`${name}@example.com`);
    id[name] = await readerOf(t[name] ?? '');
  }
  await test.db.insert(clubs).values([
    {
      id: 'open',
      name: 'Slow Russians',
      bookId: 'crime',
      week: 'Part 1',
      due: { kind: 'note', text: '10 pages a day' },
      founder: id.cy,
      openToAnyone: true,
      createdAt: DEMO_NOW,
    },
    {
      id: 'closed',
      name: 'Night Shift',
      bookId: 'dracula',
      week: 'Chapters 5 to 8',
      due: { kind: 'note', text: '' },
      founder: id.cy,
      openToAnyone: false,
      createdAt: DEMO_NOW + 1,
    },
  ]);
  await test.db.insert(clubMembers).values([
    { club: 'open', reader: id.cy ?? '', joinedAt: DEMO_NOW },
    { club: 'closed', reader: id.cy ?? '', joinedAt: DEMO_NOW },
  ]);
}, 60_000);

const call = async <T>(who: string, method: string, args: unknown[] = []): Promise<T> => {
  const res = await api.rpc<T>('club', method, args, { token: t[who] });
  if (!res.body.ok) throw new Error(`club.${method}: ${JSON.stringify(res.body)}`);
  return res.body.value;
};
const status = async (who: string, method: string, args: unknown[] = []) => (await api.rpc('club', method, args, { token: t[who] })).status;

describe('ClubRepo (Requirement 19; UI 50, 52, 53)', () => {
  it('joins an open club, putting its book on Reading, and leaves it (Requirement 12.5)', async () => {
    expect((await call<Club[]>('ada', 'listOpen')).map((c) => c.id)).toEqual(['open']);
    expect(await call('ada', 'join', ['open'])).toMatchObject({ id: 'open', memberCount: 2 });
    expect((await call<Club[]>('ada', 'listMine')).map((c) => c.id)).toEqual(['open']);
    const library = await api.rpc<{ reading: string[] }>('shelf', 'getLibrary', ['day'], { token: t.ada });
    expect(library.body.ok && library.body.value.reading).toEqual(['crime']);
    expect(await call('ada', 'listOpen')).toEqual([]);
    await call('ada', 'leave', ['open']);
    expect(await call('ada', 'listMine')).toEqual([]);
    expect(await status('ada', 'leave', ['open'])).toBe(404);
  });

  it('refuses a closed club and an unknown one', async () => {
    expect(await status('ada', 'join', ['closed'])).toBe(409);
    expect(await status('ada', 'get', ['nope'])).toBe(404);
  });

  it('creates a club with its founder and readers, refusing it without a name or a reader (UI 53.6)', async () => {
    const base = {
      name: 'Lamp Readers',
      bookId: 'dracula',
      pace: 'fourChaptersAWeek',
      readers: [id.bo],
      openToAnyone: false,
      meetingPlace: ' Corner Café ',
    };
    expect(await status('ada', 'create', [{ ...base, name: '  ' }])).toBe(400);
    expect(await status('ada', 'create', [{ ...base, readers: [] }])).toBe(400);
    const club = await call<Club>('ada', 'create', [base]);
    expect(club).toMatchObject({
      name: 'Lamp Readers',
      memberCount: 2,
      founder: id.ada,
      week: 'Chapters 1 to 4',
      due: { kind: 'note', text: 'Starts Monday · four chapters a week' },
      meeting: { place: { name: 'Corner Café' } },
    });
    const detail = await call<ClubDetail>('ada', 'get', [club.id]);
    expect(detail.notifyNewNotes).toBe(true);
    expect(detail.members.map((m) => [m.reader.id, m.status.kind])).toEqual([
      [id.ada, 'founder'],
      [id.bo, 'onPace'],
    ]);
    await call('ada', 'setNotifyNewNotes', [club.id, false]);
    expect((await call<ClubDetail>('ada', 'get', [club.id])).notifyNewNotes).toBe(false);
  });

  it('shows members with their chapter, and quiet and behind members (decision I58)', async () => {
    await call('ada', 'join', ['open']);
    await call('bo', 'join', ['open']);
    // joining made blank states for the joiners; the founder has none yet
    await test.db.insert(readingStates).values({ reader: id.cy ?? '', bookId: 'crime', furthestPage: 300, lastTurnAt: DEMO_NOW });
    await test.db
      .update(readingStates)
      .set({ furthestPage: 10, lastTurnAt: DEMO_NOW })
      .where(eqReader(id.ada ?? ''));
    await test.db
      .update(readingStates)
      .set({ furthestPage: 300, lastTurnAt: DEMO_NOW - 5 * 86_400_000 })
      .where(eqReader(id.bo ?? ''));
    const detail = await call<ClubDetail>('ada', 'get', ['open']);
    const byId = new Map(detail.members.map((m) => [m.reader.id, m]));
    expect(byId.get(id.cy ?? '')?.status).toEqual({ kind: 'founder' });
    expect(byId.get(id.bo ?? '')?.status).toEqual({ kind: 'quiet', days: 5 });
    expect(byId.get(id.ada ?? '')?.status.kind).toBe('behind');
    expect(byId.get(id.ada ?? '')?.page).toBe(10);
    expect(detail.chapterPages.length).toBeGreaterThan(30);
  });

  it('lists club mates who are not friends (UI review)', async () => {
    await call('ada', 'join', ['open']);
    await call('bo', 'join', ['open']);
    await test.db.insert(friendships).values(friendshipRow(id.ada ?? '', id.bo ?? '', DEMO_NOW));
    expect((await call<{ id: string }[]>('ada', 'mates')).map((m) => m.id)).toEqual([id.cy]);
  });

  it('keeps a club’s notes to its members', async () => {
    await call('ada', 'join', ['open']);
    await api.rpc('note', 'add', [{ bookId: 'crime', page: 1, audience: 'everyone', text: 'From a member.' }], { token: t.cy });
    await api.rpc('note', 'add', [{ bookId: 'crime', page: 1, audience: 'everyone', text: 'From outside.' }], { token: t.bo });
    await test.db
      .insert(readingStates)
      .values({ reader: id.ada ?? '', bookId: 'crime', furthestPage: 5 })
      .onConflictDoUpdate({ target: [readingStates.reader, readingStates.bookId], set: { furthestPage: 5 } });
    expect((await call<ClubDetail>('ada', 'get', ['open'])).notes.shown.map((v) => v.note.text)).toEqual(['From a member.']);
  });
});

describe('read-alongs (UI 54, 27.6)', () => {
  beforeEach(async () => {
    await test.db.insert(readAlongs).values({
      id: 'ra-1',
      club: 'open',
      bookId: 'dracula',
      title: 'Dracula by the calendar',
      description: 'Each entry unlocks on its date.',
      startsOn: '2027-05-03',
      entries: [
        { date: '2027-05-03', mark: '_3 May.', title: "Jonathan Harker's journal", place: 'Bistritz', minutes: 14 },
        { date: '2027-05-04', mark: '_4 May._', title: 'At the inn', place: 'Bistritz', minutes: 9 },
      ],
    });
  });

  it('places each entry in the text by its dated heading, and comes next on Today', async () => {
    const next = await call<ReadAlong>('ada', 'nextReadAlong');
    expect(next).toMatchObject({ id: 'ra-1', joined: false, clubJoined: 1, clubId: 'open', clubName: 'Slow Russians' });
    const [first, second] = next.entries;
    expect(first?.at).toBeGreaterThan(0);
    expect(first?.end).toBe(second?.at);
  });

  it('joins the read-along with its club, marks an entry read, and refuses an unknown one', async () => {
    const joined = await call<ReadAlong>('ada', 'joinReadAlong', ['ra-1']);
    expect(joined).toMatchObject({ joined: true, clubJoined: 2 });
    expect((await call<Club[]>('ada', 'listMine')).map((c) => c.id)).toEqual(['open']);
    expect((await call<ReadAlong>('ada', 'markEntryRead', ['ra-1', '2027-05-03'])).entries[0]?.read).toBe(true);
    expect(await status('ada', 'markEntryRead', ['ra-1', '2027-06-01'])).toBe(404);
    expect(await status('ada', 'getReadAlong', ['nope'])).toBe(404);
    // leaving the host club leaves the read-along
    await call('ada', 'leave', ['open']);
    expect((await call<ReadAlong>('ada', 'getReadAlong', ['ra-1'])).joined).toBe(false);
  });
});

function eqReader(reader: string) {
  return and(eq(readingStates.reader, reader), eq(readingStates.bookId, 'crime'));
}
