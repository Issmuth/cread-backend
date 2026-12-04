import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { count, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Club, League, NotesForReader, ReadAlong, ReaderSummary, Swap, SwapChat } from '@core/domain';

import { clubMembers, readers } from '../../src/db/schema';
import { DEMO_ACCOUNT, type DemoGraph } from '../../src/seed/demoSeed';
import { DEMO_GRAPH, worldGraph, worldIds } from '../../src/seed/demoWorld';
import { loadDemoSeed } from '../../src/seed/loadDemo';
import { pinnedClock } from '../../src/services/clock';
import { splitWorld } from '../../src/services/demo';
import { memoryObjectStore } from '../../src/storage/objectStore';
import { FEATURED_SINCE, importCatalogue } from '../../tools/ingest/catalogue';
import { testApi, type TestApi } from '../support/api';
import { openTestDb, type TestDb } from '../support/db';

const APP = resolve(process.cwd(), 'vendor/cread');
const GRAPH = JSON.parse(readFileSync(resolve(APP, 'scripts/generated/demo-seed.json'), 'utf8')) as DemoGraph;

describe('worldGraph', () => {
  const copy = worldGraph(GRAPH, 'w1');

  it('bundles the same graph the seed tool reads', () => {
    expect(DEMO_GRAPH).toEqual(GRAPH);
  });

  it('carries every id of the demo into the world, and nothing else', () => {
    const ids = worldIds(GRAPH);
    const left: string[] = [];
    const walk = (v: unknown, key: string | null): void => {
      if (typeof v === 'string') {
        if (ids.has(v) && key !== 'photo') left.push(v);
      } else if (Array.isArray(v)) v.forEach((x) => walk(x, null));
      else if (v !== null && typeof v === 'object')
        for (const [k, x] of Object.entries(v)) {
          if (ids.has(k)) left.push(k);
          walk(x, k);
        }
    };
    walk(copy, null);
    expect(left).toEqual([]);
    expect(copy.userId).toBe('corvid~w1');
    expect(copy.readers.find((r) => r.id === 'iris~w1')?.name).toBe(GRAPH.readers.find((r) => r.id === 'iris')?.name);
    // books, portraits and the demo's text stay as they are
    expect(copy.reading.map((r) => r.bookId)).toEqual(GRAPH.reading.map((r) => r.bookId));
    expect(copy.readers.map((r) => r.avatar)).toEqual(GRAPH.readers.map((r) => r.avatar));
    expect(copy.notes.map((n) => n.text)).toEqual(GRAPH.notes.map((n) => n.text));
  });
});

let test: TestDb;
let api: TestApi;
beforeAll(async () => {
  test = await openTestDb();
  api = testApi(test, { demoWorlds: true, lockDemo: true, demoClock: pinnedClock(GRAPH.demoInstant) });
  await importCatalogue({ db: test.db, store: memoryObjectStore(), cdnBase: 'https://cdn.test', now: () => GRAPH.demoInstant }, { appRoot: APP });
  await loadDemoSeed(test.db, api.auth, GRAPH, { environment: 'staging', reset: false, firstHuntWeek: FEATURED_SINCE });
}, 300_000);
afterAll(async () => {
  await test.close();
});

interface Visitor {
  readonly token: string;
  readonly world: string;
  readonly email: string;
}

async function explore(): Promise<Visitor> {
  const res = await api.rpc<{ email: string; onboardingDone: boolean }>('auth', 'logIn', [DEMO_ACCOUNT.email, DEMO_ACCOUNT.password]);
  expect(res.body).toMatchObject({ ok: true, value: { signedIn: true, onboardingDone: true } });
  const email = (res.body as { value: { email: string } }).value.email;
  const world = /^corvid\+([a-z0-9]+)@mail\.example$/.exec(email)?.[1] ?? '';
  return { token: res.headers.get('set-auth-token') ?? '', world, email };
}

async function value<T>(v: Visitor, repo: string, method: string, args: unknown[] = []): Promise<T> {
  const res = await api.rpc<T>(repo, method, args, { token: v.token });
  expect(res.body, `${repo}.${method}`).toMatchObject({ ok: true });
  return (res.body as { value: T }).value;
}

const worldsOf = (ids: readonly string[]) => [...new Set(ids.map((id) => splitWorld(id).world))];

describe('Demo_Worlds: "Explore the demo" on Staging', () => {
  let a: Visitor;
  let b: Visitor;
  let shared: number;

  it('gives each visitor a fresh copy of the whole demo on an account of its own', async () => {
    shared = (await test.db.select({ n: count() }).from(readers).where(eq(readers.world, '')))[0]?.n ?? 0;
    a = await explore();
    b = await explore();
    expect(a.world).toMatch(/^[a-z0-9]{8}$/);
    expect(b.world).not.toBe(a.world);
    for (const v of [a, b]) {
      const people = await test.db.select({ id: readers.id, name: readers.name }).from(readers).where(eq(readers.world, v.world));
      expect(people).toHaveLength(GRAPH.readers.length);
      expect(people.find((p) => p.id === `corvid~${v.world}`)?.name).toBe(DEMO_ACCOUNT.name);
    }
    // the shared demo is untouched
    expect((await test.db.select({ n: count() }).from(readers).where(eq(readers.world, '')))[0]?.n).toBe(shared);
  }, 120_000);

  it('shows each visitor only their own world in every list that spans readers', async () => {
    for (const v of [a, b]) {
      const league = await value<League>(v, 'league', 'getLeague');
      expect(worldsOf(league.rows.map((r) => r.reader.id))).toEqual([v.world]);
      expect(league.rows.find((r) => r.you)?.reader.name).toBe(DEMO_ACCOUNT.name);
      expect(league.size).toBe(GRAPH.league.rows.filter((r) => r.xp > 0).length);

      const found = await value<ReaderSummary[]>(v, 'friend', 'searchReaders', ['iris']);
      expect(found.map((r) => r.id)).toEqual([`iris~${v.world}`]);

      const open = await value<Club[]>(v, 'club', 'listOpen');
      expect(open.length).toBeGreaterThan(0);
      expect(worldsOf(open.map((c) => c.id))).toEqual([v.world]);

      expect((await value<ReadAlong>(v, 'club', 'nextReadAlong')).id).toBe(`readalong-mummy~${v.world}`);

      const notes = await value<NotesForReader>(v, 'note', 'forBook', ['crime']);
      expect(worldsOf(notes.shown.map((n) => n.writer.id))).toEqual([v.world]);
    }
  }, 120_000);

  it("keeps one visitor's changes out of another's world", async () => {
    await value(a, 'club', 'leave', [`nightshift~${a.world}`]);
    const inB = await test.db.select({ reader: clubMembers.reader }).from(clubMembers).where(eq(clubMembers.club, `nightshift~${b.world}`));
    expect(inB.map((m) => m.reader)).toContain(`corvid~${b.world}`);
    const inShared = await test.db.select({ reader: clubMembers.reader }).from(clubMembers).where(eq(clubMembers.club, 'nightshift'));
    expect(inShared.map((m) => m.reader)).toContain('corvid');
  }, 60_000);

  it("plays the scripted swap chat in each world, between that world's readers", async () => {
    for (const v of [a, b]) {
      const swap = await value<Swap>(v, 'exchange', 'answer', [
        `req-pixel-dracula~${v.world}`,
        { accept: true, pickedBookId: `paper-pixel-willows~${v.world}` },
      ]);
      const chat = await value<SwapChat>(v, 'chat', 'get', [swap.id]);
      expect(chat.entries.map((e) => e.kind)).toEqual(['system', 'message', 'message', 'proposal']);
    }
  }, 60_000);

  it('still refuses a wrong password, and opens no world for it', async () => {
    const before = (await test.db.select({ n: count() }).from(readers))[0]?.n;
    const res = await api.rpc('auth', 'logIn', [DEMO_ACCOUNT.email, 'not-the-password']);
    expect(res.body).toMatchObject({ ok: false });
    expect((await test.db.select({ n: count() }).from(readers))[0]?.n).toBe(before);
  });
});
