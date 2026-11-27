# Implementation decisions and follow-ups

Decisions made while building the `cread-backend` spec's tasks, where the spec left a choice open, with
the reason for each. Follow-ups that need a change in the app repository, or the user's input, are listed
at the end. Newest last within each section.

## Decisions

| #   | Task | Decision                                                                                                                         | Why                                                                                                                                           |
| --- | ---- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| I1  | 1.1  | `tsx` runs the code in development and `tsup` (esbuild) bundles it for production                                                | The Shared_Core imports without file extensions and through path aliases, which plain `tsc` output cannot run                                 |
| I2  | 1.1  | The backend's TypeScript flags are the app's (`strict` on bundler resolution), not TypeScript 6's stricter defaults              | The backend type-checks the vendored app files too; extra flags (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`) would fail them    |
| I3  | 1.2  | The submodule's URL is the relative `../cread`                                                                                   | The app has no remote yet; switch it to the app's Git host URL when there is one                                                              |
| I4  | 1.2  | The shared boundary includes `src/data/repositories/` (tests excluded), not only `domain/` and `engines/`                        | The backend serves that contract: it needs `REPO_METHODS` and the interfaces (spec updated)                                                   |
| I5  | 1.4  | `src/shared/coreCommit.ts` records the pinned commit; `npm run core:pin` rewrites it and a test fails on drift                   | The image has no git, so `/version` cannot ask git at run time                                                                                |
| I6  | 1.4  | One entry point, `src/main.ts`, takes the role from `ROLE` or its first argument                                                 | `node dist/main.js api` runs the same on Windows and Linux without env-var syntax                                                             |
| I7  | 2.1  | Notes and chat entries restrict deletion of their author; owned rows cascade                                                     | Requirement 7.3 keeps them under "A former reader": the deletion job re-points them first                                                     |
| I8  | 2.2  | A hand-written first migration creates `pg_trgm`                                                                                 | The trigram search indexes need it before the schema migration runs                                                                           |
| I9  | 2.3  | `ioredis` 5, not 6                                                                                                               | BullMQ and `ioredis-mock` build on 5; one Redis client in the app                                                                             |
| I10 | 2.3  | Jobs are tested through the recording JobSink; BullMQ itself against real Redis in Docker                                        | `ioredis-mock` runs no Lua, which BullMQ needs                                                                                                |
| I11 | 2.4  | The query-plan check (2.4) runs after the services exist (after task 12)                                                         | It runs `EXPLAIN` on the registered queries, which the services write                                                                         |
| I12 | 3.1  | Each method's argument schema is proved equal to its `Parameters` at compile time (`schemas.typecheck.ts`)                       | A schema can never drift from the contract; the build names the method that does                                                              |
| I13 | 3.1  | Limits the spec leaves open: ids 128 characters, search queries 200, checkpoint questions 300 and answers 120, places 120        | Generous bounds that refuse oversized bodies before any query; the app's own fields are tighter                                               |
| I14 | 3.1  | The reader-name limit (18 code points) is kept in `schemas.ts`, with a test pinning it to the engine                             | The engine holding it type-imports app state modules (Zustand, Expo) the backend does not install                                             |
| I15 | 3.2  | Rate limits: 300 calls a minute per reader, 60 per signed-out address, sliding window in Redis                                   | The spec names no figures; these leave a busy reading session far from the limit and slow a guessing script                                   |
| I16 | 3.2  | Request bodies are capped at 256 KB (413 `invalid_input`)                                                                        | The largest real argument is a 1000-character chat message; uploads go straight to storage                                                    |
| I17 | 4.1  | The Session_Token comes back in the `Set-Auth-Token` response header; a Google ID token goes up in `X-Provider-Token`            | The contract's `signUp`/`signInWithProvider` return `Session` and take no token argument; headers keep the contract unchanged                 |
| I18 | 4.1  | An emailed sign-in link ends at `/auth/app-return`, which deep-links `cread://signed-in?code=…` with a 3-minute one-time code    | Any Android app can claim a URL scheme, so the 60-day Session_Token never travels in a link; the app exchanges the code over HTTPS            |
| I19 | 4.1  | New accounts number from 010001 (a sequence) and start with the name `reader_010001` until the Card_Screen sets one              | Names are unique and required; the Demo_Seed keeps the Prototype's lower numbers                                                              |
| I20 | 4.1  | Better Auth's own rate limiter is off; the API's Rate_Limiter covers every route                                                 | Better Auth's limiter is per process; ours is shared in Redis across instances                                                                |
| I21 | 4.2  | The processes run with `TZ=UTC`; services give the Shared_Core's day engines a wall instant (Server_Clock instant + zone offset) | The engines read dates in the process's zone; shifting the instant counts every Local_Day in the reader's zone with the engines unchanged     |
| I22 | 4.2  | `onboardingDone` is recorded when `profile.saveCard` succeeds                                                                    | No contract method says onboarding finished (the app keeps it in local state); the card is the step every new reader saves (app follow-up 3)  |
| I23 | 4.2  | The AuthRepo runs outside a dispatcher transaction (`outsideTransaction` in the registry)                                        | Better Auth writes through its own connection; holding a transaction around it idles a pool connection and deadlocks single-connection PGlite |
| I24 | 4.2  | Sign-in links go only to existing accounts (the answer is the same), and a link never creates an account                         | "Email me a sign-in link" is on the Log_In_Screen; sending links to unknown addresses would let anyone mail strangers                         |
| I25 | 4.2  | `checkpointsPassedPct` is passed over met (rows in `checkpoint_answers`), rounded; `suggestions` is 0 until task 10.1            | The domain says "Checkpoints met that the User passed"; suggestions are computed by the FriendRepo service, which fills the count in          |
| I26 | 4.2  | A reader not yet in a league cohort stands 1 of 1 in Paper                                                                       | New readers join a cohort at the next week (task 9.1); the profile still needs a standing                                                     |

## Follow-ups

### In the app (`../cread`)

1. **Cap the margin-note field at 500 characters.** The server refuses longer notes (Requirement 31.3); the app's note field has no maximum.
2. **Send the Session_Token and the Google ID token as headers in the Client_Adapter** (decision I17), and handle the `cread://signed-in?code=…` deep link by posting the code to `/auth/one-time-token/verify` (decision I18). Done with task 5.2 and 16.
3. **Add `profile.finishOnboarding()` to the contract** and call it from the First_Book_Screen, so the server records onboarding at its real end instead of at the card (decision I22).
4. **Move the types `onboardingSetup` borrows from app state into `src/domain/`.** `engines/onboardingSetup.ts` type-imports `AidsState`, `DailyGoal` and `ReadingComfort` from `src/state/`, so an engine is not pure and the backend cannot import it (decision I14).

### Needing the user

1. **Does EthioDeploy fetch git submodules when it builds from GitHub?** The image needs `vendor/cread`. If not, build the image elsewhere (CI pushing to a registry) or vendor the Shared_Core differently.
2. **Does EthioDeploy's PostgreSQL allow `CREATE EXTENSION pg_trgm`?** Search needs it (decision I8).
3. The open questions of the requirements: EthioDeploy's region and real WebSocket support, the dictionary dataset, the place-search provider, the empty-state designs, and the Google and Play Store credentials.
