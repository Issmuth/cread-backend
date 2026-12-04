/**
 * Demo_Worlds: a fresh, private copy of the demo for each visitor who signs in to the shared demo account
 * on Staging ("Explore the demo"). The visitor gets a new account, `corvid+{world}@mail.example`, and the
 * Seed_Data graph is written again around it with every id of the demo's own things (readers, races,
 * clubs, read-alongs, notes, swaps, inbox and feed lines) carried into the world (`iris~{world}`), so one
 * visitor's reading, races, swaps and kudos never reach another's. Names, reader numbers, the league,
 * reader search, open clubs, read-alongs and book notes are per world (`readers.world`).
 */
import { randomBytes } from 'node:crypto';

import { eq } from 'drizzle-orm';

import type { Auth } from '../auth/auth';
import type { Db } from '../db/client';
import { authUsers, readers } from '../db/schema';
import { demoWorldEmail, inWorld } from '../services/demo';
// the app's exported Seed_Data, beside the Shared_Core in the pinned checkout (no @core path reaches scripts/);
// the Dockerfile copies it into the build stage
// eslint-disable-next-line no-restricted-imports
import demoSeedJson from '../../vendor/cread/scripts/generated/demo-seed.json';
import { seedWorld, type DemoGraph } from './demoSeed';

/** The Seed_Data graph the app exports, bundled from the pinned Shared_Core checkout. */
export const DEMO_GRAPH = demoSeedJson as unknown as DemoGraph;

/** The ids of the demo's own things: what a Demo_World copies. Book ids and automatic Checkpoints stay shared. */
export function worldIds(graph: DemoGraph): Set<string> {
  return new Set([
    graph.userId,
    ...graph.readers.map((r) => r.id),
    ...graph.races.map((r) => r.id),
    ...graph.clubs.all.map((c) => c.id),
    ...graph.readAlongs.map((r) => r.id),
    ...graph.feed.map((f) => f.id),
    ...graph.inbox.map((i) => i.id),
    ...graph.notes.map((n) => n.id),
    ...graph.checkpoints.all.map((c) => c.id),
    ...graph.exchange.paperBooks.map((b) => b.id),
    ...graph.exchange.requests.map((r) => r.id),
    ...graph.friendRequests.map((r) => r.id),
  ]);
}

/**
 * The graph with every value and key that is one of the demo's own ids carried into `world`. A `photo`
 * names one of the app's bundled portraits (`iris`), not a reader, and is kept.
 */
export function worldGraph(graph: DemoGraph, world: string): DemoGraph {
  const ids = worldIds(graph);
  const move = (s: string) => (ids.has(s) ? inWorld(s, world) : s);
  const walk = (value: unknown, key: string | null): unknown => {
    if (typeof value === 'string') return key === 'photo' ? value : move(value);
    if (Array.isArray(value)) return value.map((v) => walk(v, null));
    if (value !== null && typeof value === 'object')
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [move(k), walk(v, k)]));
    return value;
  };
  return walk(graph, null) as DemoGraph;
}

/** A new world's tag: 8 lower-case letters and digits. */
export const newWorldTag = (): string =>
  [...randomBytes(8)].map((b) => '0123456789abcdefghijklmnopqrstuvwxyz'[b % 36]).join('');

/**
 * Opens a fresh Demo_World and answers its account's email and password, for the caller to sign in with.
 * The world is written in one transaction; on failure nothing of it stays.
 */
export async function createDemoWorld(db: Db, auth: Auth, graph: DemoGraph = DEMO_GRAPH): Promise<{ email: string; password: string; world: string }> {
  const world = newWorldTag();
  const email = demoWorldEmail(world);
  const password = randomBytes(18).toString('base64url');
  // the user-create hook gives the account a placeholder reader, which seedWorld replaces with corvid's copy
  const { user } = await auth.api.signUpEmail({ body: { email, password, name: graph.account.card.name } });
  try {
    await db.transaction((tx) => seedWorld(tx, worldGraph(graph, world), { userId: user.id, world }));
  } catch (error) {
    await db.delete(readers).where(eq(readers.userId, user.id));
    await db.delete(authUsers).where(eq(authUsers.id, user.id));
    throw error;
  }
  return { email, password, world };
}
