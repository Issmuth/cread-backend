import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const FOLDER = 'src/db/migrations';
const sqlFiles = () => readdirSync(FOLDER).filter((f) => f.endsWith('.sql'));

describe('committed Migrations (Requirement 33.5)', () => {
  it('lists every SQL file in the journal, the pg_trgm extension first', () => {
    const journal = JSON.parse(readFileSync(join(FOLDER, 'meta/_journal.json'), 'utf8')) as { entries: { tag: string }[] };
    expect(journal.entries.map((e) => `${e.tag}.sql`)).toEqual(sqlFiles().sort());
    expect(readFileSync(join(FOLDER, sqlFiles().sort()[0] ?? ''), 'utf8')).toContain('CREATE EXTENSION IF NOT EXISTS pg_trgm');
  });

  it('match the schema: generating finds nothing new (run `npm run db:generate` after a schema change)', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'cread-migrations-'));
    try {
      cpSync(FOLDER, scratch, { recursive: true });
      execFileSync(
        'npx',
        ['drizzle-kit', 'generate', '--dialect', 'postgresql', '--schema', './src/db/schema/index.ts', '--out', scratch],
        {
          stdio: 'pipe',
          shell: true,
        },
      );
      expect(
        readdirSync(scratch)
          .filter((f) => f.endsWith('.sql'))
          .sort(),
      ).toEqual(sqlFiles().sort());
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }, 60_000);
});
