/**
 * Object storage (design component 9): Cloudflare R2 through its S3 API, and an in-memory store for
 * tests. The public `books` bucket sits behind the CDN, which serves every file (Requirement 32.5); the
 * Cread_API only writes and, for Uploads, signs.
 */
import { HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

export interface PutOptions {
  readonly contentType: string;
  readonly cacheControl: string;
}

export interface ObjectStore {
  put(key: string, body: Buffer | string, options: PutOptions): Promise<void>;
  /** True when an object is stored at `key`. */
  has(key: string): Promise<boolean>;
}

/** Book_Version files never change under their key (Requirement 11.1). */
export const IMMUTABLE = 'public, max-age=31536000, immutable';

export interface R2Config {
  readonly endpoint: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly bucket: string;
}

export function r2ObjectStore(config: R2Config): ObjectStore {
  const client = new S3Client({
    region: 'auto',
    endpoint: config.endpoint,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
  });
  return {
    async put(key, body, options) {
      await client.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: key,
          Body: body,
          ContentType: options.contentType,
          CacheControl: options.cacheControl,
        }),
      );
    },
    async has(key) {
      try {
        await client.send(new HeadObjectCommand({ Bucket: config.bucket, Key: key }));
        return true;
      } catch (error) {
        if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return false;
        throw error;
      }
    },
  };
}

export interface StoredObject {
  readonly body: Buffer;
  readonly contentType: string;
  readonly cacheControl: string;
}

/** Keeps objects in a map, and can be told to fail a put, for tests. */
export function memoryObjectStore(): ObjectStore & { readonly objects: Map<string, StoredObject>; failNextPut?: Error } {
  const objects = new Map<string, StoredObject>();
  const store: ObjectStore & { objects: Map<string, StoredObject>; failNextPut?: Error } = {
    objects,
    async put(key, body, options) {
      if (store.failNextPut !== undefined) {
        const error = store.failNextPut;
        delete store.failNextPut;
        throw error;
      }
      objects.set(key, {
        body: Buffer.isBuffer(body) ? body : Buffer.from(body),
        contentType: options.contentType,
        cacheControl: options.cacheControl,
      });
    },
    async has(key) {
      return objects.has(key);
    },
  };
  return store;
}
