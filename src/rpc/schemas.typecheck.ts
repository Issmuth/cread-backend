/**
 * Compile-time proof that `SCHEMAS` is the Repository_Contract (Requirement 4.3): every method of every
 * repository has a schema, no schema names a method the contract lacks, and each schema's parsed type
 * and the method's `Parameters` are assignable both ways. `npm run typecheck` fails with the offending
 * method names otherwise. This module has no run-time code.
 */
import type { RepoName, Repositories } from '@core/data/repositories';
import type { z } from 'zod';

import type { Schemas } from './schemas';

type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

type Params<R extends RepoName, M extends keyof Repositories[R]> = Repositories[R][M] extends (...args: infer P) => unknown ? P : never;

type Mismatched<R extends RepoName> = {
  [M in keyof Repositories[R] & keyof Schemas[R]]: Schemas[R][M] extends z.ZodType
    ? Mutual<z.infer<Schemas[R][M]>, Params<R, M>> extends true
      ? never
      : `${R}.${M & string}`
    : `${R}.${M & string}`;
}[keyof Repositories[R] & keyof Schemas[R]];

type Missing<R extends RepoName> = `${R}.${Exclude<keyof Repositories[R], keyof Schemas[R]> & string}`;
type Extra<R extends RepoName> = `${R}.${Exclude<keyof Schemas[R], keyof Repositories[R]> & string}`;

/** The methods whose schema is missing, extra or of the wrong type; `never` when the schemas are the contract. */
export type SchemaProblems = { [R in RepoName]: Mismatched<R> | Missing<R> | Extra<R> }[RepoName];

// fails to compile, naming each problem, unless SchemaProblems is never
export const SCHEMAS_MATCH_CONTRACT: [SchemaProblems] extends [never] ? true : `problem: ${SchemaProblems}` = true;
