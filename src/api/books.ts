/**
 * `GET /books/{id}/text` (decision I33): a redirect to the current Book_Version's text on the CDN, which
 * serves the file itself (Requirement 32.5). The target's hash tells the app when a newer version is out,
 * so the redirect is never cached and the file always is.
 */
import { and, eq, isNotNull } from 'drizzle-orm';
import type { Hono } from 'hono';

import type { Db } from '../db/client';
import { bookVersions, books } from '../db/schema';
import { errorBody } from '../rpc/errors';

export function mountBookText(app: Hono, db: Db): void {
  app.get('/books/:id/text', async (c) => {
    const [row] = await db
      .select({ url: bookVersions.textUrl })
      .from(books)
      .innerJoin(bookVersions, and(eq(bookVersions.bookId, books.id), eq(bookVersions.hash, books.currentVersion)))
      .where(and(eq(books.id, c.req.param('id')), isNotNull(bookVersions.textUrl)));
    if (row?.url == null) return c.json(errorBody('not_found', 'This book has no published text'), 404);
    c.header('Cache-Control', 'no-cache');
    return c.redirect(row.url, 302);
  });
}
