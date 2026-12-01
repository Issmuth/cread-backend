import { resolve } from 'node:path';

import type { Seal, WeeklyHunt } from '@core/domain';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { huntLineId } from '../../src/db/queries/hunt';
import { hunts, pageLog, sealDefs, sealsPressed } from '../../src/db/schema';
import { FEATURED_SINCE, readExport } from '../../tools/ingest/catalogue';
import { testApi, type TestApi } from '../support/api';
import { openTestDb, truncateAll, type TestDb } from '../support/db';
import { insertBook } from '../support/fixtures';

let test: TestDb;
let api: TestApi;
let token: string;
let me: string;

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
  token = await api.signUp('ada@example.com');
  me = (await api.auth.api.getSession({ headers: new Headers({ authorization: `Bearer ${token}` }) }))?.user.id ?? '';
  const data = await readExport(resolve(process.cwd(), 'vendor/cread'));
  await test.db.insert(sealDefs).values(data.seals.map((s, position) => ({ ...s, position })));
  await test.db
    .insert(hunts)
    .values({ week: FEATURED_SINCE, lines: data.hunt.map((l) => ({ ...l, id: huntLineId(FEATURED_SINCE, l.id) })) });
});

const ok = async <T>(repo: string, method: string, args: unknown[] = []): Promise<T> => {
  const res = await api.rpc<T>(repo, method, args, { token });
  if (!res.body.ok) throw new Error(`${repo}.${method}: ${JSON.stringify(res.body)}`);
  return res.body.value;
};

describe('QuestRepo (Requirement 16; UI 29)', () => {
  it('serves three daily quests, the month quest and the week’s hunt', async () => {
    await insertBook(test, 'crime');
    await test.db.insert(pageLog).values([
      { reader: me, day: '2027-04-01', bookId: 'crime', pages: 40 },
      { reader: me, day: '2027-03-31', bookId: 'crime', pages: 99 },
    ]);
    const board = await ok<{ daily: { kind: string }[]; month: unknown; hunt: WeeklyHunt }>('quest', 'getBoard');
    expect(board.daily.map((d) => d.kind)).toEqual(['readGoal', 'passCheckpoint', 'readTogether']);
    // no friend to read with: the together quest has no partner, and the reader's own pages do not fill it
    expect(board.daily[2]).toMatchObject({ kind: 'readTogether', progress: 0 });
    expect(board.daily[2]).not.toHaveProperty('partner');
    expect(board.month).toEqual({ pagesRead: 40, target: 300 });
    expect(board.hunt.lines).toHaveLength(5);
    // the curated hunt carried into the Demo_Date's week, with that week's ids
    expect(board.hunt.lines.every((l) => l.id.startsWith('2027-04-12:') && !l.found)).toBe(true);
    expect(board.hunt.currentId).toBe(board.hunt.lines[0]?.id);
  });

  it('marks a line found, moves the hunt on to the next line, and refuses a line not in the week', async () => {
    const { hunt } = await ok<{ hunt: WeeklyHunt }>('quest', 'getBoard');
    const first = hunt.lines[0]?.id ?? '';
    const after = await ok<WeeklyHunt>('quest', 'markHuntLineFound', [first]);
    expect(after.lines[0]?.found).toBe(true);
    // the next line is current at once, not the next day (user review, 30 Nov)
    expect(after.currentId).toBe(hunt.lines[1]?.id);
    expect((await ok<{ hunt: WeeklyHunt }>('quest', 'getBoard')).hunt.currentId).toBe(hunt.lines[1]?.id);
    expect((await api.rpc('quest', 'markHuntLineFound', [`${FEATURED_SINCE}:hunt-1`], { token })).status).toBe(404);
  });

  it('starts the next week with the hunt unfound', async () => {
    const { hunt } = await ok<{ hunt: WeeklyHunt }>('quest', 'getBoard');
    await ok('quest', 'markHuntLineFound', [hunt.lines[0]?.id]);
    api.clock.advance(7 * 86_400_000);
    const next = (await ok<{ hunt: WeeklyHunt }>('quest', 'getBoard')).hunt;
    expect(next.lines.every((l) => l.id.startsWith('2027-04-19:') && !l.found)).toBe(true);
  });
});

describe('SealRepo (Requirement 24; UI 62)', () => {
  it('lists the 24 seals in family order with progress from the reader’s data', async () => {
    const seals = await ok<Seal[]>('seal', 'list');
    expect(seals).toHaveLength(24);
    expect(seals[0]).toMatchObject({ id: 'streak-7-days', family: 'streak', progress: 0, target: 7, pressed: false });
  });

  it('presses a seal once its target is reached, dated once, and names it on the finish that pressed it (UI 45.7)', async () => {
    for (const id of ['b1', 'b2', 'b3', 'b4', 'b5']) {
      await insertBook(test, id);
      await ok('shelf', 'markFinished', [id]);
    }
    const seals = await ok<Seal[]>('seal', 'list');
    expect(seals.find((s) => s.id === 'books-5')).toMatchObject({ progress: 5, pressed: true });
    expect(seals.find((s) => s.id === 'books-10')).toMatchObject({ progress: 5, pressed: false });
    await ok('seal', 'list');
    expect(await test.db.select().from(sealsPressed).where(eq(sealsPressed.reader, me))).toEqual([
      { reader: me, seal: 'books-5', pressedOn: '2027-04-13' },
    ]);
    expect(await ok('reading', 'finishedSummary', ['b5'])).toMatchObject({ seal: { id: 'books-5', pressed: true } });
    expect(await ok('reading', 'finishedSummary', ['b4'])).not.toHaveProperty('seal');
  });
});
