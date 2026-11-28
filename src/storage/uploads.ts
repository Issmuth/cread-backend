/**
 * Uploads in the private `uploads` bucket (Requirement 27; design component 9): pre-signed PUT URLs the
 * phone uploads to directly, the object's real type and size read back at confirmation, and signed CDN
 * URLs for reading (decision I64).
 *
 * The services refer to an Upload as `upload:{key}`. The dispatcher turns every such reference in a reply
 * into a signed CDN URL for that reply's reader, so a URL is issued exactly where the service already shows
 * the object: the card to those who can see the reader, a paper-book photo to those who can see the shelf.
 */
import { createHmac } from 'node:crypto';

import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

import type { R2Config } from './objectStore';

/** The image types an Upload may have, and their key extensions (Requirement 27.1). */
export const UPLOAD_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } as const;
export type UploadType = keyof typeof UPLOAD_TYPES;
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
/** How long a pre-signed upload URL works (Requirement 27.1). */
export const PUT_URL_SECONDS = 10 * 60;
/** How long a signed CDN URL works at the least (Requirement 27.3). */
export const READ_URL_DAYS = 7;
/** Unconfirmed and unreferenced Uploads go after this long (Requirement 27.4). */
export const UNREFERENCED_MS = 24 * 3_600_000;

export const UPLOAD_REF = 'upload:';
export const isUploadRef = (value: string): boolean => value.startsWith(UPLOAD_REF);
export const uploadRef = (key: string): string => `${UPLOAD_REF}${key}`;
export const keyOfRef = (ref: string): string => ref.slice(UPLOAD_REF.length);

export interface StoredUpload {
  readonly size: number;
  readonly contentType: string;
}

export interface UploadStore {
  /** A URL the phone PUTs the file to, with its type and length fixed. */
  presignPut(key: string, contentType: UploadType, size: number): Promise<string>;
  /** The stored object's real size and type, or null when nothing was uploaded. */
  head(key: string): Promise<StoredUpload | null>;
  remove(key: string): Promise<void>;
  /** Writes an object the server made itself (an Export_Bundle). */
  put(key: string, body: string, contentType: string): Promise<void>;
  /** A pre-signed download URL for a private object, good for `seconds` (at most 7 days). */
  presignGet(key: string, seconds: number): Promise<string>;
}

export function r2UploadStore(config: R2Config): UploadStore {
  const client = new S3Client({
    region: 'auto',
    endpoint: config.endpoint,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
  });
  return {
    presignPut: (key, contentType, size) =>
      getSignedUrl(client, new PutObjectCommand({ Bucket: config.bucket, Key: key, ContentType: contentType, ContentLength: size }), {
        expiresIn: PUT_URL_SECONDS,
        signableHeaders: new Set(['content-type', 'content-length']),
      }),
    async head(key) {
      try {
        const out = await client.send(new HeadObjectCommand({ Bucket: config.bucket, Key: key }));
        return { size: out.ContentLength ?? 0, contentType: out.ContentType ?? '' };
      } catch (error) {
        if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return null;
        throw error;
      }
    },
    async remove(key) {
      await client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }));
    },
    async put(key, body, contentType) {
      await client.send(new PutObjectCommand({ Bucket: config.bucket, Key: key, Body: body, ContentType: contentType }));
    },
    presignGet: (key, seconds) => getSignedUrl(client, new GetObjectCommand({ Bucket: config.bucket, Key: key }), { expiresIn: seconds }),
  };
}

/** Keeps uploads in a map; a test "uploads" by setting an entry. */
export function memoryUploadStore(): UploadStore & { readonly objects: Map<string, StoredUpload>; readonly bodies: Map<string, string> } {
  const objects = new Map<string, StoredUpload>();
  const bodies = new Map<string, string>();
  return {
    objects,
    bodies,
    presignPut: async (key, contentType, size) => `https://uploads.test/${key}?type=${encodeURIComponent(contentType)}&size=${size}&put=1`,
    head: async (key) => objects.get(key) ?? null,
    async remove(key) {
      objects.delete(key);
      bodies.delete(key);
    },
    async put(key, body, contentType) {
      objects.set(key, { size: Buffer.byteLength(body), contentType });
      bodies.set(key, body);
    },
    presignGet: async (key, seconds) => `https://uploads.test/${key}?get=1&expires=${seconds}`,
  };
}

export interface UploadSigner {
  /** A CDN URL for the Upload, good for at least 7 days, the same all day so the phone's cache holds. */
  url(key: string, now: number): string;
}

const DAY_MS = 86_400_000;

/**
 * HMAC-SHA256 over `/{key}:{expires}` with the CDN signing key, which the CDN's edge checks before serving
 * from the private bucket. The expiry is the end of the UTC day plus 7 days.
 */
export function cdnUploadSigner(cdnBase: string, signingKey: string): UploadSigner {
  const base = cdnBase.replace(/\/+$/, '');
  return {
    url(key, now) {
      const expires = Math.floor((Math.floor(now / DAY_MS) + 1 + READ_URL_DAYS) * (DAY_MS / 1000));
      const sig = createHmac('sha256', signingKey).update(`/${key}:${expires}`).digest('base64url');
      return `${base}/${key}?exp=${expires}&sig=${sig}`;
    },
  };
}

/** Checks a signed URL as the CDN's edge does; for tests and the edge's own port. */
export function verifySignedUrl(url: string, signingKey: string, now: number): boolean {
  const parsed = new URL(url);
  const expires = Number(parsed.searchParams.get('exp'));
  const sig = parsed.searchParams.get('sig') ?? '';
  if (!Number.isFinite(expires) || expires * 1000 <= now) return false;
  const want = createHmac('sha256', signingKey).update(`${parsed.pathname}:${expires}`).digest('base64url');
  return sig === want;
}

/** The reply with every `upload:{key}` string replaced by a signed URL. */
export function signUploadRefs<T>(value: T, signer: UploadSigner, now: number): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return isUploadRef(v) ? signer.url(keyOfRef(v), now) : v;
    if (Array.isArray(v)) return v.map(walk);
    if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value) as T;
}
