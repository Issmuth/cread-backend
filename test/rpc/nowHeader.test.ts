import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { NOW_HEADER } from '../../src/rpc/dispatch';
import { pinnedClock } from '../../src/services/clock';
import { DEMO_EMAIL } from '../../src/services/demo';
import { testApi, type TestApi } from '../support/api';
import { openTestDb, truncateAll, type TestDb } from '../support/db';

let test: TestDb;
let api: TestApi;
beforeAll(async () => {
  test = await openTestDb();
  api = testApi(test);
});
afterAll(async () => {
  await test.close();
});

describe('the server clock on every RPC reply', () => {
  it('sends its now, answered or refused, so the app can read the same clock', async () => {
    const answered = await api.rpc('catalogue', 'getBooks', [[]]);
    expect(answered.headers.get(NOW_HEADER)).toBe(String(api.clock.now()));
    const refused = await api.rpc('profile', 'getCard', []);
    expect(refused.status).toBe(401);
    expect(refused.headers.get(NOW_HEADER)).toBe(String(api.clock.now()));
  });
});

describe("Staging's Demo_Date belongs to the demo account alone (decision I72)", () => {
  // a day apart from the test API's own clock, so the two can be told apart
  const DEMO_AT = Date.UTC(2027, 3, 14, 6, 41);
  let staging: TestApi;
  beforeAll(() => {
    staging = testApi(test, { demoClock: pinnedClock(DEMO_AT) });
  });

  it('answers the demo account on the pinned date and every other account in real time', async () => {
    await truncateAll(test);
    const demo = await staging.signUp(DEMO_EMAIL);
    const reader = await staging.signUp('ada@example.com');
    const onDemo = await staging.rpc('profile', 'getCard', [], { token: demo });
    expect(onDemo.headers.get(NOW_HEADER)).toBe(String(DEMO_AT));
    const onReal = await staging.rpc('profile', 'getCard', [], { token: reader });
    expect(onReal.headers.get(NOW_HEADER)).toBe(String(staging.clock.now()));
    // signed out, the server answers in its own time
    const signedOut = await staging.rpc('catalogue', 'getBooks', [[]]);
    expect(signedOut.headers.get(NOW_HEADER)).toBe(String(staging.clock.now()));
  });
});
