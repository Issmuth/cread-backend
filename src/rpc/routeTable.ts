/**
 * The RPC_Routes (Requirement 4.1): one `POST /rpc/{repo}/{method}` per method of the contract's
 * `REPO_METHODS`, each with its argument schema and whether a signed-out caller may use it (4.6).
 */
import { REPO_METHODS, REPO_NAMES } from '@core/data/repositories/contract/methods';
import type { RepoName } from '@core/data/repositories';
import type { z } from 'zod';

import { SCHEMAS } from './schemas';

/** The methods a signed-out caller may use (Requirement 4.6). */
export const PUBLIC_METHODS: ReadonlySet<string> = new Set([
  'auth.signUp',
  'auth.logIn',
  'auth.signInWithProvider',
  'auth.requestPasswordReset',
  'auth.requestSignInLink',
  'profile.checkName',
]);

export interface Route {
  readonly repo: RepoName;
  readonly method: string;
  readonly path: string;
  readonly schema: z.ZodType<readonly unknown[]>;
  readonly public: boolean;
}

function buildRoutes(): ReadonlyMap<string, Route> {
  const routes = new Map<string, Route>();
  for (const repo of REPO_NAMES) {
    const schemas = SCHEMAS[repo] as Readonly<Record<string, z.ZodType<readonly unknown[]>>>;
    for (const method of Object.keys(REPO_METHODS[repo])) {
      const schema = schemas[method];
      // schemas.typecheck.ts makes this unreachable; the check keeps a broken build from serving a route without one
      if (schema === undefined) throw new Error(`No argument schema for ${repo}.${method}`);
      const key = `${repo}.${method}`;
      routes.set(key, { repo, method, path: `/rpc/${repo}/${method}`, schema, public: PUBLIC_METHODS.has(key) });
    }
  }
  return routes;
}

/** Every route, keyed `repo.method`. */
export const ROUTES: ReadonlyMap<string, Route> = buildRoutes();

export function findRoute(repo: string, method: string): Route | undefined {
  return ROUTES.get(`${repo}.${method}`);
}
