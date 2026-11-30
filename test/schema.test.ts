import { is } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import * as schema from '../src/db/schema';

const tables = Object.values(schema as Record<string, unknown>).filter((value): value is PgTable => is(value, PgTable));
const configs = tables.map((table) => getTableConfig(table));

describe('Database schema (design, Data Models)', () => {
  it('defines every area of the data model, each table once', () => {
    const names = configs.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of [
      'readers',
      'books',
      'book_versions',
      'reading_states',
      'page_log',
      'streaks',
      'weekly_xp',
      'races',
      'checkpoints',
      'notes',
      'clubs',
      'paper_books',
      'swaps',
      'chat_entries',
      'inbox_items',
      'settings',
      'push_tokens',
      'uploads',
      'moderation_queue',
    ]) {
      expect(names).toContain(name);
    }
  });

  it('gives every table a primary key', () => {
    const missing = configs.filter((c) => c.primaryKeys.length === 0 && !c.columns.some((col) => col.primary)).map((c) => c.name);
    expect(missing).toEqual([]);
  });

  it('points every foreign key at a table of the schema', () => {
    const names = new Set(configs.map((c) => c.name));
    const dangling = configs.flatMap((c) =>
      c.foreignKeys.map((fk) => getTableConfig(fk.reference().foreignTable).name).filter((target) => !names.has(target)),
    );
    expect(dangling).toEqual([]);
  });
});
