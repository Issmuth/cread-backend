# Implementation decisions and follow-ups

Decisions made while building the `cread-backend` spec's tasks, where the spec left a choice open, with
the reason for each. Follow-ups that need a change in the app repository, or the user's input, are listed
at the end. Newest last within each section.

## Decisions

| #   | Task | Decision                                                                                                                  | Why                                                                                                                                        |
| --- | ---- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| I1  | 1.1  | `tsx` runs the code in development and `tsup` (esbuild) bundles it for production                                         | The Shared_Core imports without file extensions and through path aliases, which plain `tsc` output cannot run                              |
| I2  | 1.1  | The backend's TypeScript flags are the app's (`strict` on bundler resolution), not TypeScript 6's stricter defaults       | The backend type-checks the vendored app files too; extra flags (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`) would fail them |
| I3  | 1.2  | The submodule's URL is the relative `../cread`                                                                            | The app has no remote yet; switch it to the app's Git host URL when there is one                                                           |
| I4  | 1.2  | The shared boundary includes `src/data/repositories/` (tests excluded), not only `domain/` and `engines/`                 | The backend serves that contract: it needs `REPO_METHODS` and the interfaces (spec updated)                                                |
| I5  | 1.4  | `src/shared/coreCommit.ts` records the pinned commit; `npm run core:pin` rewrites it and a test fails on drift            | The image has no git, so `/version` cannot ask git at run time                                                                             |
| I6  | 1.4  | One entry point, `src/main.ts`, takes the role from `ROLE` or its first argument                                          | `node dist/main.js api` runs the same on Windows and Linux without env-var syntax                                                          |
| I7  | 2.1  | Notes and chat entries restrict deletion of their author; owned rows cascade                                              | Requirement 7.3 keeps them under "A former reader": the deletion job re-points them first                                                  |
| I8  | 2.2  | A hand-written first migration creates `pg_trgm`                                                                          | The trigram search indexes need it before the schema migration runs                                                                        |
| I9  | 2.3  | `ioredis` 5, not 6                                                                                                        | BullMQ and `ioredis-mock` build on 5; one Redis client in the app                                                                          |
| I10 | 2.3  | Jobs are tested through the recording JobSink; BullMQ itself against real Redis in Docker                                 | `ioredis-mock` runs no Lua, which BullMQ needs                                                                                             |
| I11 | 2.4  | The query-plan check (2.4) runs after the services exist (after task 12)                                                  | It runs `EXPLAIN` on the registered queries, which the services write                                                                      |
| I12 | 3.1  | Each method's argument schema is proved equal to its `Parameters` at compile time (`schemas.typecheck.ts`)                | A schema can never drift from the contract; the build names the method that does                                                           |
| I13 | 3.1  | Limits the spec leaves open: ids 128 characters, search queries 200, checkpoint questions 300 and answers 120, places 120 | Generous bounds that refuse oversized bodies before any query; the app's own fields are tighter                                            |
| I14 | 3.1  | The reader-name limit (18 code points) is kept in `schemas.ts`, with a test pinning it to the engine                      | The engine holding it type-imports app state modules (Zustand, Expo) the backend does not install                                          |

## Follow-ups

### In the app (`../cread`)

1. **Cap the margin-note field at 500 characters.** The server refuses longer notes (Requirement 31.3); the app's note field has no maximum.
2. **Move the types `onboardingSetup` borrows from app state into `src/domain/`.** `engines/onboardingSetup.ts` type-imports `AidsState`, `DailyGoal` and `ReadingComfort` from `src/state/`, so an engine is not pure and the backend cannot import it (decision I14).

### Needing the user

1. **Does EthioDeploy fetch git submodules when it builds from GitHub?** The image needs `vendor/cread`. If not, build the image elsewhere (CI pushing to a registry) or vendor the Shared_Core differently.
2. **Does EthioDeploy's PostgreSQL allow `CREATE EXTENSION pg_trgm`?** Search needs it (decision I8).
3. The open questions of the requirements: EthioDeploy's region and real WebSocket support, the dictionary dataset, the place-search provider, the empty-state designs, and the Google and Play Store credentials.
