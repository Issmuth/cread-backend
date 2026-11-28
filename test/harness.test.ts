import { eq, sql } from 'drizzle-orm';
import fc from 'fast-check';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { readers } from '../src/db/schema';
import { openTestDb, truncateAll, type TestDb } from './support/db';
import { DEMO_NOW, DEMO_ZONE, testContext } from './support/context';
import { testRedis } from './support/redis';

let test: TestDb;
beforeAll(async () => {
  test = await openTestDb();
});
afterAll(async () => {
  await test.close();
});
beforeEach(async () => {
  await truncateAll(test);
});

const reader = (id: string, name: string, readerNo: number) => ({
  id,
  name,
  nameLower: name.toLowerCase(),
  readerNo,
  memberSince: '2027-03-30',
  admitted: '2027-03-30',
  face: { kind: 'colour', colour: 'coal' } as const,
  avatar: { kind: 'letter', letter: name[0] ?? 'R' } as const,
  timeZone: DEMO_ZONE,
  createdAt: DEMO_NOW,
});

describe('test harness (Requirement 38.1)', () => {
  it('applies the Migrations to an in-process PostgreSQL', async () => {
    const { rows } = await test.client.query<{ n: number }>("select count(*)::int as n from pg_tables where schemaname = 'public'");
    expect(rows[0]?.n).toBe(57);
  });

  it('writes and reads typed rows through a transaction, and rolls back on error', async () => {
    await test.db.transaction(async (tx) => {
      await tx.insert(readers).values(reader('r-1', 'Corvid_reads', 4217));
    });
    await expect(
      test.db.transaction(async (tx) => {
        await tx.insert(readers).values(reader('r-2', 'Irisftw', 1));
        throw new Error('roll back');
      }),
    ).rejects.toThrow('roll back');
    const rows = await test.db.select().from(readers);
    expect(rows.map((r) => r.id)).toEqual(['r-1']);
    expect(rows[0]).toMatchObject({ memberSince: '2027-03-30', createdAt: DEMO_NOW, face: { kind: 'colour', colour: 'coal' } });
  });

  it('matches names by trigram similarity (pg_trgm)', async () => {
    await test.db.insert(readers).values([reader('r-1', 'PixelPioneer', 1), reader('r-2', 'Marlow_reads', 2)]);
    const found = await test.db
      .select({ id: readers.id })
      .from(readers)
      .where(sql`${readers.nameLower} % ${'pixelpioner'}`);
    expect(found).toEqual([{ id: 'r-1' }]);
  });

  it('starts each test from empty tables', async () => {
    expect(await test.db.select().from(readers).where(eq(readers.id, 'r-1'))).toEqual([]);
  });

  it('builds a ServiceContext with a pinned clock and recording sinks', () => {
    const ctx = testContext(test.db, { reader: 'r-1' });
    expect(ctx.clock.now()).toBe(DEMO_NOW);
    ctx.clock.advance(86_400_000);
    expect(ctx.clock.now()).toBe(DEMO_NOW + 86_400_000);
    ctx.events.invalidate(['r-2'], ['chat']);
    ctx.jobs.enqueue({ name: 'push-send', data: { to: 'r-2' }, key: 'k' });
    expect(ctx.recorded).toEqual({
      events: [{ readers: ['r-2'], areas: ['chat'] }],
      jobs: [{ name: 'push-send', data: { to: 'r-2' }, key: 'k' }],
      headers: new Map(),
    });
  });

  it('offers an in-memory Redis with pub/sub', async () => {
    const pub = testRedis();
    const sub = pub.duplicate();
    const got = new Promise<string>((resolve) => sub.on('message', (_channel: string, message: string) => resolve(message)));
    await sub.subscribe('live:r-1');
    await pub.publish('live:r-1', '{"areas":["inbox"]}');
    expect(await got).toBe('{"areas":["inbox"]}');
    expect(await pub.set('k', 'v')).toBe('OK');
  });

  it('runs property tests at least 100 times', () => {
    let runs = 0;
    fc.assert(
      fc.property(fc.integer(), () => {
        runs += 1;
      }),
    );
    expect(runs).toBeGreaterThanOrEqual(100);
  });
});
