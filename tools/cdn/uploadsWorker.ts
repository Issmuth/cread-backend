/**
 * The CDN's edge (Requirements 11.1, 27.3; decisions I64, I74, I81): a Cloudflare Worker that is the
 * whole `CDN_BASE_URL`, so the CDN needs no domain of its own (its free `workers.dev` address will do).
 *
 * - `/books/…` comes from the public books bucket (`BOOKS`) with immutable caching: Book_Version files
 *   never change under their content-hashed keys.
 * - `/uploads/{key}?exp={seconds}&sig={base64url}` comes from the private uploads bucket (`UPLOADS`) only
 *   when `sig` is the HMAC-SHA256 of `/{key}:{exp}` under `CDN_SIGNING_KEY` and `exp` has not passed,
 *   exactly as the API's `cdnUploadSigner` signs.
 * - Anything else is a 403, and a missing object a 404; nothing in either bucket is listed.
 *
 * Deploy it with Wrangler (see `docs/deploy.md`): R2 bindings `BOOKS` and `UPLOADS` and the secret
 * `CDN_SIGNING_KEY`, on `workers.dev` or on the CDN's own domain.
 */

/** The R2 binding's surface the Worker uses. */
export interface UploadsBucket {
  get(key: string): Promise<{ body: ReadableStream; httpMetadata?: { contentType?: string }; httpEtag?: string } | null>;
}

export interface Env {
  /** The public books bucket; without it, `/books/…` is not served here (a domain on the bucket serves it). */
  readonly BOOKS?: UploadsBucket;
  readonly UPLOADS: UploadsBucket;
  readonly CDN_SIGNING_KEY: string;
}

const encoder = new TextEncoder();

function base64url(bytes: ArrayBuffer): string {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/** Equal strings in time that does not depend on where they differ. */
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** True when the URL carries a live signature for its path. */
export async function signatureHolds(url: URL, signingKey: string, nowMs: number): Promise<boolean> {
  const exp = Number(url.searchParams.get('exp'));
  const sig = url.searchParams.get('sig') ?? '';
  if (!Number.isSafeInteger(exp) || exp * 1000 <= nowMs || sig === '') return false;
  const key = await crypto.subtle.importKey('raw', encoder.encode(signingKey), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const want = base64url(await crypto.subtle.sign('HMAC', key, encoder.encode(`${url.pathname}:${exp}`)));
  return same(sig, want);
}

export async function handle(request: Request, env: Env, nowMs: number): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
  const url = new URL(request.url);
  if (url.pathname.startsWith('/books/') && env.BOOKS !== undefined) {
    const book = await env.BOOKS.get(decodeURIComponent(url.pathname.slice(1)));
    if (book === null) return new Response('Not found', { status: 404 });
    const headers = new Headers({ 'cache-control': 'public, max-age=31536000, immutable', 'content-type': book.httpMetadata?.contentType ?? 'application/octet-stream' });
    if (book.httpEtag !== undefined) headers.set('etag', book.httpEtag);
    return new Response(request.method === 'HEAD' ? null : book.body, { headers });
  }
  if (!url.pathname.startsWith('/uploads/') || !(await signatureHolds(url, env.CDN_SIGNING_KEY, nowMs)))
    return new Response('Forbidden', { status: 403 });
  const object = await env.UPLOADS.get(decodeURIComponent(url.pathname.slice(1)));
  if (object === null) return new Response('Not found', { status: 404 });
  // the phone may keep it until the link expires, and no shared cache keeps it at all
  const maxAge = Math.max(0, Math.floor(Number(url.searchParams.get('exp')) - nowMs / 1000));
  const headers = new Headers({
    'cache-control': `private, max-age=${maxAge}`,
    'content-type': object.httpMetadata?.contentType ?? 'application/octet-stream',
  });
  if (object.httpEtag !== undefined) headers.set('etag', object.httpEtag);
  return new Response(request.method === 'HEAD' ? null : object.body, { headers });
}

export default {
  // the edge's own time: this runs on Cloudflare, outside the Cread_API's Server_Clock
  fetch: (request: Request, env: Env): Promise<Response> => handle(request, env, Date.now()),
};
