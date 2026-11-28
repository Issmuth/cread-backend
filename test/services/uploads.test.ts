import type { PaperBook, ReaderCard } from '@core/domain';
import { eq } from 'drizzle-orm';
import fc from 'fast-check';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { friendships, readers, uploads } from '../../src/db/schema';
import { cleanupUploads, type UploadTicket } from '../../src/services/uploads';
import { keyOfRef, MAX_UPLOAD_BYTES, verifySignedUrl } from '../../src/storage/uploads';
import { TEST_CDN_KEY, testApi, type TestApi } from '../support/api';
import { DEMO_NOW } from '../support/context';
import { openTestDb, truncateAll, type TestDb } from '../support/db';
import { friendshipRow } from '../support/fixtures';

let test: TestDb;
let api: TestApi;
const t: Record<string, string> = {};
const id: Record<string, string> = {};
const DAY = 86_400_000;

const readerOf = async (token: string) =>
  (await api.auth.api.getSession({ headers: new Headers({ authorization: `Bearer ${token}` }) }))?.user.id ?? '';

beforeAll(async () => {
  test = await openTestDb();
  api = testApi(test);
});
afterAll(async () => {
  await test.close();
});

async function people(): Promise<void> {
  await truncateAll(test);
  await api.reset();
  api.uploadStore.objects.clear();
  for (const name of ['ada', 'bo']) {
    t[name] = await api.signUp(`${name}@example.com`);
    id[name] = await readerOf(t[name] ?? '');
  }
}

const call = async <T>(who: string, repo: string, method: string, args: unknown[] = []): Promise<T> => {
  const res = await api.rpc<T>(repo, method, args, { token: t[who] });
  if (!res.body.ok) throw new Error(`${repo}.${method}: ${JSON.stringify(res.body)}`);
  return res.body.value;
};
const code = async (who: string, repo: string, method: string, args: unknown[] = []) => {
  const res = await api.rpc(repo, method, args, { token: t[who] });
  return res.body.ok ? 'ok' : res.body.error.code;
};

/** Requests, "uploads" and confirms a picture; returns its reference. */
async function upload(who: string, kind: string, type = 'image/jpeg', size = 1000): Promise<string> {
  const ticket = await call<UploadTicket>(who, 'uploads', 'requestUrl', [kind, type, size]);
  api.uploadStore.objects.set(keyOfRef(ticket.ref), { size, contentType: type });
  return (await call<{ ref: string }>(who, 'uploads', 'confirm', [ticket.ref])).ref;
}

const signedUrls = (value: unknown): string[] => JSON.stringify(value).match(/https:\/\/cdn\.test\/uploads\/[^"]+/g) ?? [];

describe('Uploads (Requirements 27.1, 27.2)', () => {
  beforeEach(people);

  it('issues a 10-minute upload URL for a JPEG, PNG or WebP of at most 5 MB', async () => {
    const ticket = await call<UploadTicket>('ada', 'uploads', 'requestUrl', ['paperPhoto', 'image/webp', 2048]);
    expect(ticket.ref).toMatch(new RegExp(`^upload:uploads/${id.ada}/.+\\.webp$`));
    expect(ticket.headers).toEqual({ 'Content-Type': 'image/webp', 'Content-Length': '2048' });
    expect(ticket.expiresAt).toBe(DEMO_NOW + 600_000);
    expect(ticket.url).toContain(keyOfRef(ticket.ref));
    expect(await code('ada', 'uploads', 'requestUrl', ['paperPhoto', 'image/gif', 10])).toBe('invalid_input');
    expect(await code('ada', 'uploads', 'requestUrl', ['paperPhoto', 'image/png', MAX_UPLOAD_BYTES + 1])).toBe('invalid_input');
    expect(await code('ada', 'uploads', 'requestUrl', ['banner', 'image/png', 10])).toBe('invalid_input');
    expect(await code('ada', 'uploads', 'nope', [])).toBe('not_found');
    expect((await api.rpc('uploads', 'requestUrl', ['face', 'image/png', 10])).status).toBe(401);
  });

  it('checks what was uploaded at confirmation, and refuses another reader’s upload', async () => {
    const ticket = await call<UploadTicket>('ada', 'uploads', 'requestUrl', ['paperPhoto', 'image/jpeg', 1000]);
    expect(await code('ada', 'uploads', 'confirm', [ticket.ref])).toBe('not_found');
    expect(await code('bo', 'uploads', 'confirm', [ticket.ref])).toBe('not_found');
    // a different file than was asked for is deleted, its request left unconfirmed for the clean-up
    api.uploadStore.objects.set(keyOfRef(ticket.ref), { size: 9999, contentType: 'image/jpeg' });
    expect(await code('ada', 'uploads', 'confirm', [ticket.ref])).toBe('invalid_input');
    expect(api.uploadStore.objects.has(keyOfRef(ticket.ref))).toBe(false);
    expect((await test.db.select().from(uploads)).map((r) => r.confirmedAt)).toEqual([null]);
    const ref = await upload('ada', 'paperPhoto');
    // confirming twice is the same
    expect((await call<{ ref: string }>('ada', 'uploads', 'confirm', [ref])).ref).toBe(ref);
  });

  it('caps the open requests of the last hour', async () => {
    for (let i = 0; i < 30; i++) await call('ada', 'uploads', 'requestUrl', ['paperPhoto', 'image/jpeg', 10]);
    expect(await code('ada', 'uploads', 'requestUrl', ['paperPhoto', 'image/jpeg', 10])).toBe('limit_reached');
  });
});

describe('Signed CDN URLs (Requirement 27.3)', () => {
  beforeEach(people);

  it('makes a face photo the card photo others see as a signed 7-day URL, and a colour face lets it go', async () => {
    await test.db.insert(friendships).values(friendshipRow(id.ada ?? '', id.bo ?? '', DEMO_NOW));
    const ref = await upload('ada', 'face');
    expect((await call<ReaderCard>('ada', 'profile', 'getCard')).face).toEqual({ kind: 'photo' });
    const list = await call<unknown[]>('bo', 'friend', 'list');
    const [url] = signedUrls(list);
    expect(url).toContain(keyOfRef(ref));
    expect(verifySignedUrl(url ?? '', TEST_CDN_KEY, DEMO_NOW + 7 * DAY)).toBe(true);
    expect(verifySignedUrl(url ?? '', TEST_CDN_KEY, DEMO_NOW + 9 * DAY)).toBe(false);
    expect(verifySignedUrl((url ?? '').replace('sig=', 'sig=x'), TEST_CDN_KEY, DEMO_NOW)).toBe(false);
    expect(JSON.stringify(list)).not.toContain('upload:');
    // a new face lets the old one go; a colour face lets go of the photo and shows a letter
    const next = await upload('ada', 'face');
    const card = await call<ReaderCard>('ada', 'profile', 'getCard');
    await call('ada', 'profile', 'saveCard', [{ name: card.name, face: { kind: 'colour', colour: 'moss' } }]);
    const rows = await test.db.select().from(uploads);
    expect(rows.every((r) => r.releasedAt !== null)).toBe(true);
    expect(rows.map((r) => r.key).sort()).toEqual([keyOfRef(ref), keyOfRef(next)].sort());
    expect(signedUrls(await call('bo', 'friend', 'list'))).toEqual([]);
  });

  it('takes only the reader’s own confirmed photo for a paper book, and lets it go with the book', async () => {
    const theirs = await upload('bo', 'paperPhoto');
    const add = (who: string, coverUri: string) =>
      api.rpc<PaperBook>('exchange', 'addPaperBook', [{ title: 'Mine', author: 'Me', condition: 'Good', openToSwap: true, coverUri }], {
        token: t[who],
      });
    expect((await add('ada', theirs)).body).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    const ref = await upload('ada', 'paperPhoto');
    const res = await add('ada', ref);
    if (!res.body.ok) throw new Error('add failed');
    expect(signedUrls(res.body.value)).toHaveLength(1);
    const [row] = await test.db
      .select()
      .from(uploads)
      .where(eq(uploads.key, keyOfRef(ref)));
    expect(row?.releasedAt).toBeNull();
    await call('ada', 'exchange', 'removePaperBook', [res.body.value.id]);
    const [after] = await test.db
      .select()
      .from(uploads)
      .where(eq(uploads.key, keyOfRef(ref)));
    expect(after?.releasedAt).toBe(DEMO_NOW);
  });
});

describe('Upload clean-up (Requirement 27.4)', () => {
  beforeEach(people);

  it('deletes unconfirmed and unreferenced uploads after 24 hours, keeping what is in use', async () => {
    await call('ada', 'uploads', 'requestUrl', ['paperPhoto', 'image/jpeg', 10]);
    const loose = await upload('ada', 'paperPhoto');
    const face = await upload('ada', 'face');
    expect(await test.db.transaction((tx) => cleanupUploads(tx, api.uploadStore, DEMO_NOW + DAY - 1))).toBe(0);
    expect(await test.db.transaction((tx) => cleanupUploads(tx, api.uploadStore, DEMO_NOW + DAY + 1))).toBe(2);
    expect((await test.db.select({ key: uploads.key }).from(uploads)).map((r) => r.key)).toEqual([keyOfRef(face)]);
    expect(api.uploadStore.objects.has(keyOfRef(loose))).toBe(false);
    expect(api.uploadStore.objects.has(keyOfRef(face))).toBe(true);
  });
});

describe('Property 18: Uploads stay private (Requirements 27.3, 27.4)', () => {
  it('signs a picture only for readers allowed to see what it belongs to', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom('friend', 'stranger', 'blocks', 'blocked'), fc.boolean(), async (relation, showShelf) => {
        await people();
        if (relation === 'friend') await test.db.insert(friendships).values(friendshipRow(id.ada ?? '', id.bo ?? '', DEMO_NOW));
        const face = await upload('ada', 'face');
        const photo = await upload('ada', 'paperPhoto');
        await call('ada', 'exchange', 'addPaperBook', [
          { title: 'Mine', author: 'Me', condition: 'Good', openToSwap: true, coverUri: photo },
        ]);
        await call('ada', 'settings', 'setPrivacy', ['showPaperShelf', showShelf]);
        if (relation === 'blocks') await call('ada', 'friend', 'block', [id.bo]);
        if (relation === 'blocked') await call('bo', 'friend', 'block', [id.ada]);
        const [ada] = await test.db
          .select({ name: readers.name })
          .from(readers)
          .where(eq(readers.id, id.ada ?? ''));

        const seen: unknown[] = [];
        for (const [repo, method, args] of [
          ['friend', 'list', []],
          ['friend', 'searchReaders', [ada?.name ?? '']],
          ['friend', 'suggestions', []],
          ['exchange', 'shelvesToBrowse', []],
          ['exchange', 'theirShelf', [id.ada]],
          ['friend', 'profile', [id.ada]],
        ] as const) {
          const res = await api.rpc(repo, method, [...args], { token: t.bo });
          if (res.body.ok) seen.push(res.body.value);
        }
        const urls = signedUrls(seen);
        const visible = relation === 'friend' || relation === 'stranger';
        const shelf = relation === 'friend' && showShelf;
        expect(urls.some((u) => u.includes(keyOfRef(face)))).toBe(visible);
        expect(urls.some((u) => u.includes(keyOfRef(photo)))).toBe(shelf);
        expect(JSON.stringify(seen)).not.toContain('upload:');
        for (const u of urls) expect(verifySignedUrl(u, TEST_CDN_KEY, DEMO_NOW)).toBe(true);
      }),
    );
  }, 600_000);
});
