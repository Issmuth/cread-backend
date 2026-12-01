import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';

import { mountLegal, PRIVACY_PATH, SUPPORT_EMAIL } from '../src/legal/routes';

describe('the public privacy policy (Play listing)', () => {
  const app = new Hono();
  mountLegal(app);

  it('serves the policy as a page without sign-in', async () => {
    const res = await app.request(PRIVACY_PATH);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    const html = await res.text();
    expect(html).toContain('<title>Privacy policy · Cread</title>');
    expect(html).toContain(SUPPORT_EMAIL);
    expect(html).toContain('Delete my account');
    expect(html).not.toContain('<script');
  });
});
