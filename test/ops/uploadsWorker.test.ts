import { describe, expect, it } from 'vitest';

import { cdnUploadSigner } from '../../src/storage/uploads';
import { handle, signatureHolds, type UploadsBucket } from '../../tools/cdn/uploadsWorker';

const KEY = 'k'.repeat(32);
const NOW = Date.parse('2027-04-13T06:41:00Z');
const signer = cdnUploadSigner('https://uploads.cdn.example', KEY);
const objectKey = 'uploads/r-1/up_1.jpg';

const bucket: UploadsBucket = {
  get: async (key) =>
    key === objectKey ? { body: new Blob(['jpeg bytes']).stream(), httpMetadata: { contentType: 'image/jpeg' }, httpEtag: '"e1"' } : null,
};
const env = { UPLOADS: bucket, CDN_SIGNING_KEY: KEY };

describe('Uploads CDN edge (Requirement 27.3, decision I74)', () => {
  it('serves exactly what the API signs, until the link expires', async () => {
    const url = signer.url(objectKey, NOW);
    const res = await handle(new Request(url), env, NOW);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('jpeg bytes');
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    expect(res.headers.get('cache-control')).toMatch(/^private, max-age=\d+$/);
    const exp = Number(new URL(url).searchParams.get('exp'));
    expect(await signatureHolds(new URL(url), KEY, exp * 1000 - 1)).toBe(true);
    expect((await handle(new Request(url), env, exp * 1000)).status).toBe(403);
  });

  it('refuses an altered, foreign or unsigned link, and anything but a read', async () => {
    const url = new URL(signer.url(objectKey, NOW));
    const other = new URL(url);
    other.pathname = '/uploads/r-2/up_9.jpg';
    expect((await handle(new Request(other), env, NOW)).status).toBe(403);
    const longer = new URL(url);
    longer.searchParams.set('exp', String(Number(url.searchParams.get('exp')) + 86_400));
    expect((await handle(new Request(longer), env, NOW)).status).toBe(403);
    expect((await handle(new Request(`https://uploads.cdn.example/${objectKey}`), env, NOW)).status).toBe(403);
    expect(
      (await handle(new Request(cdnUploadSigner('https://uploads.cdn.example', 'x'.repeat(32)).url(objectKey, NOW)), env, NOW)).status,
    ).toBe(403);
    expect((await handle(new Request(url, { method: 'PUT', body: 'x' }), env, NOW)).status).toBe(405);
  });

  it('answers 404 for a signed key that holds nothing', async () => {
    expect((await handle(new Request(signer.url('uploads/r-1/gone.jpg', NOW)), env, NOW)).status).toBe(404);
  });
});
