import { defineConfig } from 'drizzle-kit';

/** Migrations are generated from src/db/schema and committed (Requirement 33.5, steering 2.3). */
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema/index.ts',
  out: './src/db/migrations',
  dbCredentials: { url: process.env.DATABASE_URL ?? 'postgres://localhost:5432/cread' },
  strict: true,
  verbose: true,
});
