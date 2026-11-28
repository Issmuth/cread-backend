/**
 * The Contract_Suite against the Cread_API (Requirements 35.2, 38.3; task 5.3): the app's
 * `REPO_CONTRACT_CASES` through its Client_Adapter, over an in-process fetch to the Hono app. The
 * catalogue is imported once with the Ingest_Tool; each test then starts from the Demo_Seed (the app's
 * Seed_Data graph, `scripts/generated/demo-seed.json`), a pinned Server_Clock and the demo reader signed in.
 *
 * All 22 repositories pass, so all 22 are gated: `npm test` and the pre-commit gate run them, split over
 * the four `contract.*.test.ts` files so Vitest runs them side by side (decision I28). `CONTRACT_REPOS`
 * (comma list) limits a run to some repositories.
 */
import type { RepoName } from '@core/data/repositories';
import type { ReaderId } from '@core/domain';
import { REPO_NAMES } from '@core/data/repositories/contract/methods';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createHttpRepositories, memoryTokenStore, type HttpClient } from '@core/data/http';
import { describeBackendContract, REPO_CONTRACT_CASES } from '@core/data/repositories/contract';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { DEMO_ACCOUNT, seedDemo, type DemoGraph } from '../../src/seed/demoSeed';
import { memoryObjectStore } from '../../src/storage/objectStore';
import { FEATURED_SINCE, importCatalogue } from '../../tools/ingest/catalogue';
import { testApi, TEST_BASE, TEST_CORE, type TestApi } from '../support/api';
import { openTestDb, truncateAllButCatalogue, type RanStatement, type TestDb } from '../support/db';
import { memoryUploadStore } from '../../src/storage/uploads';
import { SWEEPS, type SweepDeps } from '../../src/jobs/sweeps';
import { buildExport, deleteAccount } from '../../src/jobs/account';
import { recordingSender } from '../../src/auth/email';
import { memoryPushService } from '../../src/push/service';
import { sequentialScans } from './queryPlan';
import { CONTRACT_GROUPS } from './gated';

// the cases are written for Jest's globals; Vitest's are the same shape
Object.assign(globalThis, { describe, it, expect, beforeEach, afterEach });

export function runContract(group: readonly RepoName[]): void {
  const only = process.env.CONTRACT_REPOS?.split(',').map((s) => s.trim());
  const names = only === undefined ? group : group.filter((n) => only.includes(n));
  let test: TestDb;
  // the statements the cases ran, for the query-plan check; the seed's own are left out
  const ran: RanStatement[] = [];
  let live = false;
  let api: TestApi;
  let client: HttpClient;

  const APP = resolve(process.cwd(), 'vendor/cread');
  const GRAPH = JSON.parse(readFileSync(resolve(APP, 'scripts/generated/demo-seed.json'), 'utf8')) as DemoGraph;

  /** A fresh Demo_Seed over the imported catalogue, the clock at the Demo_Date. */
  async function freshDemo(): Promise<void> {
    live = false;
    await truncateAllButCatalogue(test, FEATURED_SINCE);
    await api.reset();
    api.clock.set(GRAPH.demoInstant);
    await seedDemo(test.db, api.auth, GRAPH);
    live = true;
  }

  beforeAll(async () => {
    test = await openTestDb({ push: (statement) => live && ran.push(statement) });
    api = testApi(test);
    await importCatalogue(
      { db: test.db, store: memoryObjectStore(), cdnBase: 'https://cdn.test', now: () => GRAPH.demoInstant },
      { appRoot: APP },
    );
  }, 300_000);
  afterAll(async () => {
    await test.close();
  });

  // an empty suite fails in Vitest, so the cases run only when some repository is chosen
  if (names.length > 0)
    describeBackendContract(
      'Cread_API',
      async () => {
        await freshDemo();
        client = createHttpRepositories({
          baseUrl: TEST_BASE,
          fetch: async (url, init) => api.app.request(url, init),
          tokens: memoryTokenStore(),
          coreCommit: TEST_CORE,
          timeZone: () => DEMO_ACCOUNT.zone,
          sleep: async () => undefined,
          readRetries: 0,
        });
        await client.repositories.auth.logIn(DEMO_ACCOUNT.email, DEMO_ACCOUNT.password);
        return client.repositories;
      },
      REPO_CONTRACT_CASES,
      names,
    );

  describe(`Contract runner (${group.join(', ')})`, () => {
    it('signs the demo reader in through the Client_Adapter over the in-process API', async () => {
      await freshDemo();
      const tokens = memoryTokenStore();
      const adapter = createHttpRepositories({
        baseUrl: TEST_BASE,
        fetch: async (url, init) => api.app.request(url, init),
        tokens,
        coreCommit: TEST_CORE,
        timeZone: () => DEMO_ACCOUNT.zone,
      });
      const session = await adapter.repositories.auth.logIn(DEMO_ACCOUNT.email, DEMO_ACCOUNT.password);
      expect(session).toEqual({ signedIn: true, onboardingDone: true, email: DEMO_ACCOUNT.email });
      expect(await tokens.get()).toBeTruthy();
      expect(await adapter.repositories.profile.getCard()).toMatchObject({ name: DEMO_ACCOUNT.name, readerNo: DEMO_ACCOUNT.readerNo });
    });

    // last in the file, after every case of the group has run (Requirement 32.3, task 2.4)
    it('runs no statement the cases ran as a sequential scan of a growing table', async () => {
      if (ran.length === 0) return;
      // the Worker's scheduled sweeps too, a day and three weeks on (past the read-along's first entry at
      // 09:00), so every day-, week-, race- and swap-close and every notice runs
      await freshDemo();
      const deps: SweepDeps = {
        db: test.db,
        events: { publish: async () => undefined },
        enqueue: async () => undefined,
        uploads: memoryUploadStore(),
        push: memoryPushService(),
      };
      for (const later of [GRAPH.demoInstant + 86_400_000, Date.parse('2027-05-03T06:00:00Z')])
        for (const sweep of Object.values(SWEEPS)) await sweep(deps, later);
      // and the on-demand account jobs: an export, then deleting a friend and the demo reader
      const store = memoryUploadStore();
      await buildExport({ db: test.db, store, mail: recordingSender() }, { reader: GRAPH.userId, requestedAt: 1 }, GRAPH.demoInstant);
      for (const reader of ['iris', GRAPH.userId] as ReaderId[]) await deleteAccount({ db: test.db, store }, reader, GRAPH.demoInstant);
      expect(await sequentialScans(test.client, ran)).toEqual([]);
    }, 120_000);

    it('gates every repository of the contract exactly once', () => {
      expect(CONTRACT_GROUPS.flat().sort()).toEqual([...REPO_NAMES].sort());
    });
  });
}
