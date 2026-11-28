/**
 * Uploads (Requirement 27; decision I64): `uploads.requestUrl` and `uploads.confirm`, the two RPC
 * extensions beside the contract, and the rules the services use to take an Upload into use, let it go,
 * and clean up what nothing uses.
 *
 * An Upload is unreferenced from its confirmation until an object takes it (`released_at` is set), and
 * again once that object lets go of it; the Worker deletes it 24 hours after that, or 24 hours after an
 * unconfirmed request.
 */
import { and, count, eq, gte, inArray, isNotNull, isNull, lt, or } from 'drizzle-orm';

import type { Executor } from '../db/queries/streak';
import { readers, uploads } from '../db/schema';
import { RepoError } from '../rpc/errors';
import { newId } from '../shared/ids';
import {
  isUploadRef,
  keyOfRef,
  MAX_UPLOAD_BYTES,
  PUT_URL_SECONDS,
  UNREFERENCED_MS,
  UPLOAD_TYPES,
  uploadRef,
  type UploadStore,
  type UploadType,
} from '../storage/uploads';

export type UploadKind = 'face' | 'ownCover' | 'paperPhoto';
export const UPLOAD_KINDS: readonly UploadKind[] = ['face', 'ownCover', 'paperPhoto'];
/** Unconfirmed requests a reader may hold from the last hour. */
export const OPEN_REQUESTS_AN_HOUR = 30;

export interface UploadTicket {
  /** The reference to hand back to `uploads.confirm` and then to the object that uses it. */
  readonly ref: string;
  /** Where the phone PUTs the file, with these headers, before `expiresAt`. */
  readonly url: string;
  readonly headers: { 'Content-Type': UploadType; 'Content-Length': string };
  readonly expiresAt: number;
}

export async function requestUpload(
  q: Executor,
  store: UploadStore,
  me: string,
  kind: string,
  type: string,
  size: number,
  now: number,
): Promise<UploadTicket> {
  if (!UPLOAD_KINDS.includes(kind as UploadKind)) throw new RepoError('invalid_input', 'Unknown upload kind');
  if (!(type in UPLOAD_TYPES)) throw new RepoError('invalid_input', 'A picture is a JPEG, PNG or WebP');
  if (!Number.isInteger(size) || size <= 0 || size > MAX_UPLOAD_BYTES) throw new RepoError('invalid_input', 'A picture is at most 5 MB');
  const [open] = await q
    .select({ n: count() })
    .from(uploads)
    .where(and(eq(uploads.reader, me), isNull(uploads.confirmedAt), gte(uploads.requestedAt, now - 3_600_000)));
  if ((open?.n ?? 0) >= OPEN_REQUESTS_AN_HOUR) throw new RepoError('limit_reached', 'Too many pictures at once');
  const contentType = type as UploadType;
  const key = `uploads/${me}/${newId('up')}.${UPLOAD_TYPES[contentType]}`;
  await q.insert(uploads).values({ key, reader: me, kind: kind as UploadKind, contentType, size, requestedAt: now });
  return {
    ref: uploadRef(key),
    url: await store.presignPut(key, contentType, size),
    headers: { 'Content-Type': contentType, 'Content-Length': String(size) },
    expiresAt: now + PUT_URL_SECONDS * 1000,
  };
}

/** Checks what was really uploaded and records it; a face becomes the reader's card photo at once. */
export async function confirmUpload(q: Executor, store: UploadStore, me: string, ref: string, now: number): Promise<{ ref: string }> {
  const key = isUploadRef(ref) ? keyOfRef(ref) : ref;
  const [row] = await q
    .select()
    .from(uploads)
    .where(and(eq(uploads.key, key), eq(uploads.reader, me)));
  if (row === undefined) throw new RepoError('not_found', 'This upload was not found');
  if (row.confirmedAt !== null) return { ref: uploadRef(key) };
  const stored = await store.head(key);
  if (stored === null) throw new RepoError('not_found', 'Nothing was uploaded');
  if (stored.size > MAX_UPLOAD_BYTES || stored.size !== row.size || stored.contentType !== row.contentType) {
    // the refusal rolls the transaction back, so the request stays unconfirmed for the clean-up to take
    await store.remove(key);
    throw new RepoError('invalid_input', 'The uploaded file is not the picture that was asked for');
  }
  await q.update(uploads).set({ confirmedAt: now, releasedAt: now }).where(eq(uploads.key, key));
  if (row.kind === 'face') {
    const [reader] = await q.select({ avatar: readers.avatar }).from(readers).where(eq(readers.id, me));
    await useUpload(q, me, uploadRef(key), ['face']);
    await q
      .update(readers)
      .set({ face: { kind: 'photo' }, avatar: { kind: 'photo', photo: uploadRef(key) } })
      .where(eq(readers.id, me));
    if (reader?.avatar.kind === 'photo') await releaseUpload(q, reader.avatar.photo, now);
  }
  return { ref: uploadRef(key) };
}

/** Takes the reader's own confirmed Upload into use; invalid_input for anything else. */
export async function useUpload(q: Executor, me: string, ref: string, kinds: readonly UploadKind[]): Promise<void> {
  const [row] = await q
    .select()
    .from(uploads)
    .where(and(eq(uploads.key, keyOfRef(ref)), eq(uploads.reader, me), isNotNull(uploads.confirmedAt)));
  if (row === undefined || !kinds.includes(row.kind)) throw new RepoError('invalid_input', 'This picture was not uploaded by the reader');
  await q.update(uploads).set({ releasedAt: null }).where(eq(uploads.key, row.key));
}

/** Lets go of an Upload when the object that used it no longer does; other strings are left alone. */
export async function releaseUpload(q: Executor, ref: string | null | undefined, now: number): Promise<void> {
  if (ref == null || !isUploadRef(ref)) return;
  await q
    .update(uploads)
    .set({ releasedAt: now })
    .where(and(eq(uploads.key, keyOfRef(ref)), isNull(uploads.releasedAt)));
}

/** The Worker's daily `upload-cleanup` (Requirement 27.4): deletes what nothing has used for 24 hours. */
export async function cleanupUploads(q: Executor, store: UploadStore, now: number): Promise<number> {
  const cutoff = now - UNREFERENCED_MS;
  const gone = await q
    .select({ key: uploads.key })
    .from(uploads)
    .where(or(and(isNull(uploads.confirmedAt), lt(uploads.requestedAt, cutoff)), lt(uploads.releasedAt, cutoff)));
  for (const { key } of gone) await store.remove(key);
  if (gone.length > 0)
    await q.delete(uploads).where(
      inArray(
        uploads.key,
        gone.map((g) => g.key),
      ),
    );
  return gone.length;
}
