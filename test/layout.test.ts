import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** The folder layout of the design (Requirement 1.1). */
const FOLDERS = [
  'src/api',
  'src/rpc',
  'src/services',
  'src/rules',
  'src/db',
  'src/jobs',
  'src/live',
  'src/auth',
  'src/storage',
  'src/push',
  'src/config',
  'src/shared',
  'tools',
  'test',
];

describe('project layout', () => {
  it.each(FOLDERS)('has %s', (folder) => {
    expect(existsSync(folder)).toBe(true);
  });
});
