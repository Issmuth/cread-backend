import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The Shared_Core import boundary (Requirement 2.3): every module the backend may reach in
 * vendor/cread imports, at run time, only Node-safe packages and the app folders the backend is
 * allowed to share. Type-only imports are erased and cannot pull app code in, so they are skipped.
 * DOM globals are caught by the type check instead, as this project compiles without the DOM library.
 */
const SRC = join('vendor', 'cread', 'src');
const SHARED = ['domain', 'engines', join('data', 'repositories')];
const ALLOWED_FOLDERS = ['domain', 'engines', 'data/repositories'];
const FORBIDDEN_PACKAGES = /^(react|react-native|expo|expo-[\w-]+|@expo\/|@react-native|@shopify\/react-native)/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** Specifiers of the runtime (not type-only) imports and re-exports of a module. */
function runtimeImports(text: string): string[] {
  const specs: string[] = [];
  const pattern = /^\s*(import|export)\s+(type\s+)?(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gm;
  for (const m of text.matchAll(pattern)) if (m[2] === undefined) specs.push(m[3] ?? '');
  return specs;
}

/** The app folder a specifier lands in, relative to vendor/cread/src, or null for a package. */
function appFolder(from: string, spec: string): string | null {
  if (spec.startsWith('@/')) return spec.slice(2);
  if (spec.startsWith('.'))
    return relative(SRC, join(from, '..', spec))
      .split(sep)
      .join('/');
  return null;
}

const files = SHARED.flatMap((folder) => sourceFiles(join(SRC, folder))).filter(
  // the reusable contract suite runs on Jest globals; the backend uses it only from its tests
  (path) => !path.endsWith('describeRepoContract.ts') && !path.endsWith(join('contract', 'cases.ts')),
);

describe('Shared_Core boundary', () => {
  it('finds the shared modules', () => {
    expect(files.length).toBeGreaterThan(40);
  });

  it.each(files.map((f) => [relative(SRC, f)]))('%s imports only shared folders and Node-safe packages', (rel) => {
    const path = join(SRC, rel);
    const bad = runtimeImports(readFileSync(path, 'utf8')).filter((spec) => {
      if (FORBIDDEN_PACKAGES.test(spec)) return true;
      const folder = appFolder(path, spec);
      return folder !== null && !ALLOWED_FOLDERS.some((ok) => folder === ok || folder.startsWith(`${ok}/`));
    });
    expect(bad).toEqual([]);
  });
});
