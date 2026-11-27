/**
 * The Contract_Suite against the Cread_API (Requirements 35.2, 38.3; task 5.3): the app's
 * `REPO_CONTRACT_CASES` through its Client_Adapter, over an in-process fetch to the Hono app, each test
 * on a fresh Database with the Demo_Seed, a pinned Server_Clock and the demo reader signed in.
 *
 * `npm run test:contract` runs all 22 repositories. `CONTRACT_REPOS` (comma list) limits it to some repositories;
 * `npm test` runs the repositories in `GATED_REPOS`, the ones whose services and seed rows exist, so the
 * pre-commit gate holds every passing area to the contract (decision I28).
 */
import type { RepoName } from '@core/data/repositories';
import { REPO_NAMES } from '@core/data/repositories/contract/methods';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createHttpRepositories, memoryTokenStore, type HttpClient } from '@core/data/http';
import { describeBackendContract, REPO_CONTRACT_CASES } from '@core/data/repositories/contract';
import { DEMO_ACCOUNT, seedDemo } from '../../src/seed/demoSeed';
import { testApi, TEST_BASE, TEST_CORE, type TestApi } from '../support/api';
import { openTestDb, truncateAll, type TestDb } from '../support/db';
import { GATED_REPOS } from './gated';

// the cases are written for Jest's globals; Vitest's are the same shape
Object.assign(globalThis, { describe, it, expect, beforeEach, afterEach });

const only = process.env.CONTRACT_REPOS;
// `npm run test:contract` runs all 22; npm names the running script in npm_lifecycle_event
const full = process.env.CONTRACT_ALL === '1' || process.env.npm_lifecycle_event === 'test:contract';
const names: readonly RepoName[] = only ? (only.split(',').map((s) => s.trim()) as RepoName[]) : full ? REPO_NAMES : GATED_REPOS;

let test: TestDb;
let api: TestApi;
let client: HttpClient;

beforeAll(async () => {
  test = await openTestDb();
  api = testApi(test);
});
afterAll(async () => {
  await test.close();
});

// an empty suite fails in Vitest, so the cases run only when some repository is chosen
if (names.length > 0)
  describeBackendContract(
    'Cread_API',
    async () => {
      await truncateAll(test);
      await api.reset();
      await seedDemo(test.db, api.auth);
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

describe('Contract runner', () => {
  it('signs the demo reader in through the Client_Adapter over the in-process API', async () => {
    await truncateAll(test);
    await api.reset();
    await seedDemo(test.db, api.auth);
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

  it('gates only repositories of the contract', () => {
    for (const name of GATED_REPOS) expect(REPO_NAMES).toContain(name);
  });
});
