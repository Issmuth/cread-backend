import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { NOW_HEADER } from '../../src/rpc/dispatch';
import { testApi, type TestApi } from '../support/api';
import { openTestDb, type TestDb } from '../support/db';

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
