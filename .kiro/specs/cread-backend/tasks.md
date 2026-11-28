# Implementation Plan: cread-backend

## Overview

The plan builds the backend in TypeScript on Node.js 22, bottom-up: foundation and the Shared_Core bridge, the database and its test harness, the RPC layer, auth, the contract suite and the app's Client_Adapter, then the services area by area (catalogue and ingest, reading and streaks, leagues and races, social, exchange), then uploads, the Live_Channel, jobs and push, staging, and operations. Every task ends wired into the previous ones.

Notes for every task:
- Read the current documentation of every library before writing code against it (Hono, Drizzle, Better Auth, BullMQ, the R2 S3 API, `expo-server-sdk`, PGlite). Do not work from memory.
- Rules live in the Shared_Core or in `src/rules/`, never in route handlers or job processors. Port a rule from the Reference_Implementation (`vendor/cread/src/data/mock/`) by keeping its engine calls and replacing graph reads and writes with queries in the call's transaction.
- Every time comes from the Server_Clock and every local day from the reader's Reader_Time_Zone.
- Tasks marked "(in `../cread`)" change the app repository and follow its steering file and its commit conventions.
- Run `npm run typecheck`, `npm run lint` and `npm test` before a task is marked done.

## Tasks

- [x] 1. Project foundation
  - [x] 1.1 Scaffold the TypeScript project
    - Create the folder layout of the design, `package.json` scripts (`dev`, `build`, `start:api`, `start:worker`, `typecheck`, `lint`, `test`, `db:generate`, `db:migrate`, `ingest`), strict `tsconfig.json`, ESLint rules (no `any`, no `@ts-ignore`, no default exports outside entry points) and Vitest
    - Add `.gitignore` for `.env*`, keys, Backups and build output, and keep `.kiro/` tracked
    - Make `typecheck`, `lint` and `test` the pre-commit gate
    - _Requirements: 1.1, 1.2, 1.3, 1.5, 38.5_

  - [x] 1.2 Add the Shared_Core bridge
    - Add `cread/` as the submodule `vendor/cread/` pinned to the commit the app's `main` points at
    - Map `@core/domain`, `@core/engines/*` and the app's `@/` alias inside them; build the import-boundary check that fails on React, React Native, Expo, DOM or other app folders
    - Import `REPO_METHODS` and the `Repositories` types; a smoke test compiles one engine call (`computeStreak`)
    - _Requirements: 2.1, 2.2, 2.3_

  - [x] 1.3 Validate configuration at start-up
    - Write the environment schema of design component 1 and `.env.example`; exit with the variable's name on failure
    - Add a redacting logger (pino) that never prints secrets, tokens or emails
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 33.1_

  - [x] 1.4 Add entry points, health, version and the Dockerfile
    - `server.ts` (Hono on Node), `worker.ts`, `ROLE` switch, `GET /healthz`, `GET /readyz` (Database and Redis), `GET /version` (Shared_Core commit)
    - A multi-stage `Dockerfile` with the submodule included, non-root user, one image for both roles
    - Keep no reader state in process memory, so instances can be added
    - _Requirements: 1.4, 2.4, 32.2, 33.2, 34.1, 34.2_

- [x] 2. Database and test harness
  - [x] 2.1 Define the Drizzle schema
    - One schema file per area of the design's data model table, with the listed keys and indexes and `pg_trgm` for catalogue search
    - _Requirements: 32.3, 9.4_

  - [x] 2.2 Generate and apply Migrations
    - Commit the first Migration; apply pending Migrations at API start-up under a PostgreSQL advisory lock so only one instance migrates
    - _Requirements: 33.5_

  - [x] 2.3 Build the test harness
    - PGlite with Migrations applied per test file, an in-memory Redis substitute, a pinned Server_Clock, and a `ServiceContext` builder with recording EventSink and JobSink
    - Set fast-check's default to at least 100 runs per property
    - _Requirements: 38.1, 38.2, 8.1_

  - [x]* 2.4 Write the query-plan check
    - Run `EXPLAIN` on every registered query against a table filled past 1,000 rows and fail on a sequential scan
    - _Requirements: 32.3_

- [x] 3. RPC layer
  - [x] 3.1 Build the route table and argument schemas
    - Generate one route per `REPO_METHODS` entry; write one argument schema per method; add a type test that each schema's inferred type equals the method's parameters
    - _Requirements: 4.1, 4.3_

  - [x] 3.2 Write the dispatcher and middleware
    - Request id, core-version check (`426`), session check (`401`, public methods excepted), `X-Time-Zone` capture, Rate_Limiter (`429` with `Retry-After`), transaction per call with retry on serialisation failure, events and jobs released after commit, error mapping to the five codes
    - A Database connection pool sized from `DATABASE_POOL_SIZE`, and a shared page-cursor helper for growing lists
    - _Requirements: 4.2, 4.4, 4.5, 4.6, 4.7, 5.1, 5.2, 5.3, 8.2, 32.4_

  - [x]* 3.3 Write property test for the route table
    - **Property 1: The route table is the contract**
    - **Validates: Requirements 4.1**

  - [x]* 3.4 Write property test for serialisation
    - **Property 2: Values survive the wire**
    - **Validates: Requirements 4.2, 4.4**

  - [x]* 3.5 Write property test for error mapping
    - **Property 3: Error codes round trip**
    - **Validates: Requirements 5.1, 5.2**

  - [x]* 3.6 Write property test for the Rate_Limiter
    - **Property 16: Rate limits hold in every window**
    - **Validates: Requirements 5.3, 6.6, 31.2**

- [x] 4. Authentication
  - [x] 4.1 Mount Better Auth
    - Drizzle adapter, bearer tokens for mobile, email and password (8+ characters), Google ID-token sign-in (Apple rejected with `invalid_input` until the iOS release), magic links, email verification, 60-day renewing sessions
    - An `EmailSender` interface with a Resend implementation (its Node SDK, `RESEND_API_KEY`, a custom sending domain with SPF and DKIM) and a recording stub for tests
    - _Requirements: 6.1, 6.2, 6.3, 6.5_

  - [x] 4.2 Implement the AuthRepo and ProfileRepo services
    - The AuthRepo table of design component 6, sign-in rate limits, email change through confirmation, `onboardingDone` and Reader_Time_Zone on the profile, the reader-name check of UI Requirement 22
    - _Requirements: 6.4, 6.6, 6.7, 7.2_

  - [x]* 4.3 Write auth flow tests
    - Sign-up, log-in, wrong password limits, links (expiry, single use, same answer for unknown emails), email change, session revocation
    - _Requirements: 6.1, 6.3, 6.4, 6.5, 6.6_

- [x] 5. Contract suite and Client_Adapter
  - [x] 5.1 Write the contract cases for all 22 repositories (in `../cread`)
    - Fill `REPO_CONTRACT_CASES` from the `cread-ui-port` requirements and the Mock_Backend's behaviour, each case from the seed and a pinned clock, and run them against the Mock_Backend in the app's test run
    - _Requirements: 35.1, 35.2_

  - [x] 5.2 Build the Client_Adapter (in `../cread`)
    - `HttpRepositories` from `REPO_METHODS`, `{ ok, value | error }` decoding to `RepoError`, read retries on `unavailable`, `401` sign-out, `X-Time-Zone` and `X-Cread-Core` headers, Session_Token in `expo-secure-store`
    - _Requirements: 36.1, 36.3_

  - [ ] 5.3 Run the contract cases against the Cread_API
    - A Vitest runner that builds the Client_Adapter over an in-process fetch to the Hono app with the Demo_Seed loaded; unimplemented services fail with their names listed
    - Refused rules reject with the Reference_Implementation's codes; a disagreement is settled by the `cread-ui-port` requirements and the losing side fixed; a submodule pin change merges only with the suite passing
    - _Requirements: 2.5, 5.4, 35.2, 35.3, 38.3_

- [x] 6. Checkpoint - Foundation, RPC and contract harness
  - Ensure all tests pass, ask the user if questions arise.

- [x] 7. Catalogue and the Ingest_Tool
  - [x] 7.1 Implement the CatalogueRepo service
    - All eight methods with the orders and Content_Variants of the Reference_Implementation; covers as `url` refs; spines through `makeSpine` with spine `url` refs or Cover_Strips; `bundled` and the current Book_Version URL
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5_

  - [x] 7.2 Port the text step of the Ingest_Tool
    - Read a local Gutenberg file; build paragraphs, headings and Canonical_Pages with the Shared_Core Text_Pipeline and pagination; refuse a book that fails the checks
    - _Requirements: 10.1, 10.2, 11.2_

  - [x] 7.3 Port the art step of the Ingest_Tool
    - Port the crop boxes, trim, Cover_Strip window search, ink choice and label rule of `cread/scripts/build-spines.py` to Node with `sharp`, keeping every constant; check the output strips against the app's `coverStrips.ts` within rounding
    - _Requirements: 10.3_

  - [x] 7.4 Publish Book_Versions
    - Content-hashed keys in the public bucket with immutable caching; switch the Catalogue row and `book_versions` in one transaction; skip unchanged books
    - _Requirements: 10.4, 10.5, 11.1, 32.5_

  - [x] 7.5 Import the app's catalogue
    - `ingest --all`: the 64 books with META, drawers, featured shelves and first-book options, the 10 bundled texts and the 27 photographed covers
    - _Requirements: 10.6, 9.5_

  - [x]* 7.6 Write property test for ingest
    - **Property 14: Ingest is atomic and idempotent**
    - **Validates: Requirements 10.4, 10.5**

  - [x]* 7.7 Write property test for positions across Book_Versions
    - **Property 15: Positions survive re-ingest**
    - **Validates: Requirements 11.4**

- [x] 8. Reading, streaks and XP
  - [x] 8.1 Implement the ShelfRepo service
    - Library shelves, Up next, add to Reading (and the club's book on joining), mark finished
    - _Requirements: 12.1, 12.5_

  - [x] 8.2 Implement the ReadingRepo service
    - `recordPageTurn` in one transaction with an idempotency key; page log by Local_Day; position, today summary, friends in book, chapter done, finished summary (1-day minimum), daily parts
    - _Requirements: 12.1, 12.2, 12.3, 12.4, 8.3_

  - [x] 8.3 Implement the StreakRepo service and the day-close rule
    - Streak_Engine over stored days, Freeze purchase and spend with the Reference_Implementation's codes, Friend_Streak; `closeReaderDay` shared by the Worker and the first call of a day
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 8.5, 30.4_

  - [x]* 8.4 Write property test for page turns
    - **Property 4: Page turns count once**
    - **Validates: Requirements 12.2, 12.3**

  - [x]* 8.5 Write property test for local days
    - **Property 5: Local days follow the reader's zone**
    - **Validates: Requirements 8.3, 13.3**

  - [x]* 8.6 Write property test for streak parity
    - **Property 6: Streak parity with the engine**
    - **Validates: Requirements 13.1, 13.4**

  - [x]* 8.7 Write property test for freezes
    - **Property 7: Freezes never overdraw**
    - **Validates: Requirements 13.2**

- [x] 9. Leagues, races, checkpoints, quests and seals
  - [x] 9.1 Implement the LeagueRepo service and the week-close rule
    - Cohorts of up to 30 by time zone, XP from pages and Checkpoints, ranking, the move rule (top 10 with XP up, 26 and below down), XP reset, last-week card, Inbox_Items, re-forming
    - _Requirements: 14.1, 14.2, 14.3, 14.4, 14.5, 8.4_

  - [x] 9.2 Implement the RaceRepo and CheckpointRepo services
    - Create, invite, join, decline, standings with `raceGating`, results; automatic and written Checkpoints with `checkpoints`, verify and set, answers without leaking the right answer, XP once, privacy skip
    - _Requirements: 15.1, 15.2, 15.3, 15.4, 15.6_

  - [x] 9.3 Implement the race-close rule
    - Close at the end date, results and seals, shared by the Worker and RaceRepo
    - _Requirements: 15.5, 30.4_

  - [x] 9.4 Implement the QuestRepo and SealRepo services
    - Daily, together and monthly quests from the page log; the weekly hunt and found lines; the 24 seals with pressed dates, Inbox_Items and Feed_Items
    - _Requirements: 16.1, 16.2, 24.1, 24.2_

  - [x]* 9.5 Write property test for the week close
    - **Property 8: Week close keeps cohorts whole and fair**
    - **Validates: Requirements 14.3, 14.5, 30.2**

  - [x]* 9.6 Write property test for checkpoint secrecy
    - **Property 9: No answer before passing**
    - **Validates: Requirements 15.1, 15.2**

- [ ] 10. Social
  - [x] 10.1 Implement the FriendRepo service
    - Friends with status lines, requests, profiles with live streak stamps, suggestions, reader search, remove, report to the Moderation_Queue, block and unblock with their effects, invite links
    - _Requirements: 20.1, 20.3, 20.5, 20.6, 31.1_

  - [x] 10.2 Implement the FeedRepo service and the feed writer
    - Feed_Items from real events for friends and club mates, idempotent kudos, nudges once per day with Inbox_Item and push
    - _Requirements: 20.2, 20.4_

  - [x] 10.3 Implement the NoteRepo service
    - The visibility rule through `noteVisibility`, blocked readers left out, idempotent kudos, length and rate limits
    - _Requirements: 17.1, 17.2, 17.3, 31.2, 31.3_

  - [x] 10.4 Implement the ClubRepo service
    - Mine, open, join and leave (with the read-along), create, notify setting, members and chapters, read-along entries placed by dated headings and unlocked by Local_Day, entries read, mates
    - _Requirements: 19.1, 19.2, 19.3_

  - [x] 10.5 Implement the InboxRepo and SettingsRepo services
    - Inbox list, unread count, mark read, the 200-item cap; privacy and notification settings and their enforcement points
    - _Requirements: 25.1, 25.2, 26.1, 26.2_

  - [ ] 10.6 Implement the WordRepo and PlaceRepo services
    - Load the dictionary dataset chosen in Open question 2; saved words with the Word_Scheduler; place search through the provider of Open question 3 with a 24-hour cache; saved and club places
    - Done except the dataset and provider loads (open questions 2 and 3): the WordRepo and PlaceRepo are served, the dictionary and places from the app's seed behind a PlaceSearch interface with the 24-hour cache (decision I59)
    - _Requirements: 18.1, 18.2, 18.3, 23.1, 23.2_

  - [x]* 10.7 Write property test for blocking
    - **Property 11: Blocking hides both ways**
    - **Validates: Requirements 17.2, 20.3, 20.6**

- [x] 11. Exchange, swaps and chat
  - [x] 11.1 Implement the ExchangeRepo service
    - Paper_Shelves visible to friends and club mates, add, update, remove, browse, their shelf, asks with the request limits, withdraw, answer, handovers moving books in one transaction
    - _Requirements: 21.1, 21.2, 21.3, 21.5_

  - [x] 11.2 Implement the SwapRepo and ChatRepo services and the lapse rules
    - Swaps, call off, real two-member chat with proposals, agreements and meet places, chat close and read-only week, message limits; request and swap lapse shared by the Worker and the services
    - _Requirements: 21.4, 22.1, 22.2, 22.4, 22.5, 30.4_

  - [x]* 11.3 Write property test for exchange invariants
    - **Property 10: Exchange invariants under concurrency**
    - **Validates: Requirements 21.3, 21.4, 21.5**

- [x] 12. Checkpoint - All 22 repositories
  - Ensure all tests pass and the Contract_Suite passes against the Cread_API, ask the user if questions arise.

- [x] 13. Uploads
  - [x] 13.1 Add the R2 client and pre-signed uploads
    - `uploads.requestUrl` (JPEG, PNG, WebP, 5 MB, 10 minutes) and `uploads.confirm` with type and size checks, recorded against the reader
    - _Requirements: 27.1, 27.2_

  - [x] 13.2 Serve Uploads through signed CDN URLs
    - 7-day signed URLs issued only to readers allowed to see the object; the clean-up of unreferenced Uploads
    - _Requirements: 27.3, 27.4_

  - [x]* 13.3 Write property test for upload privacy
    - **Property 18: Uploads stay private**
    - **Validates: Requirements 27.3, 27.4**

- [x] 14. Live_Channel
  - [x] 14.1 Serve the Live_Channel
    - `/live` over WebSocket with an SSE fallback, Session_Token authentication, Redis pub/sub per reader, 25-second heartbeats
    - _Requirements: 28.1, 28.3, 28.4_

  - [x] 14.2 Emit Invalidation_Events from the services
    - Each service records the areas and readers its writes affect (race moves, chat, notes, inbox, swaps); events are published after commit only
    - _Requirements: 28.2, 15.3, 17.4, 22.3, 25.3_

  - [x]* 14.3 Write property test for fan-out
    - **Property 13: Events reach the right readers**
    - **Validates: Requirements 28.2, 28.3**

- [x] 15. Jobs and push
  - [x] 15.1 Set up the Job_Queue and schedules
    - BullMQ queues, repeatable schedules of design component 8, idempotency keys, 5 retries with backoff, failed jobs kept
    - _Requirements: 30.1, 30.2, 30.3_

  - [x] 15.2 Write the job processors
    - Day close, week close, race close, exchange lapse, read-along and daily-part notices, weekly hunt, upload clean-up; each calls the shared rule in its own transaction
    - _Requirements: 13.3, 14.3, 15.5, 16.3, 19.4, 21.4, 27.4, 30.1_

  - [x] 15.3 Add push notifications
    - Push_Token registration RPC extensions, the batched sender, receipts and token clean-up, `{ screen, params }` payloads, notification settings respected, no server-sent daily reminder
    - _Requirements: 29.1, 29.2, 29.3, 29.4, 26.2_

  - [x] 15.4 Build export and account deletion
    - The Export_Bundle with its emailed 7-day link; deletion that revokes sessions at once and removes, anonymises and calls off within 30 days, the page log included
    - _Requirements: 7.1, 7.3, 7.4, 39.4_

  - [x] 15.5 Add the nightly Backup
    - `pg_dump` compressed to the Object_Store with 14 daily and 8 weekly kept, encrypted with the operator's key
    - _Requirements: 33.4, 39.2_

  - [x]* 15.6 Write property test for job idempotence
    - **Property 12: Jobs are idempotent**
    - **Validates: Requirements 30.2**

  - [x]* 15.7 Write property test for account deletion
    - **Property 17: Deletion leaves no trace**
    - **Validates: Requirements 7.3, 7.4**

- [ ] 16. App integration (in `../cread`)
  - [ ] 16.1 Switch the registry
    - `EXPO_PUBLIC_BACKEND=http|mock`; the Mock_Backend stays the default for development and the Screen_Gallery
    - _Requirements: 36.2_

  - [ ] 16.2 Connect the Live_Channel
    - Open while in the foreground, map areas to TanStack Query invalidations, reconnect with backoff and refetch active queries
    - _Requirements: 36.4, 28.4_

  - [ ] 16.3 Download and cache book texts
    - Download a Book_Version on first open, store it, load it through the `BundledBook` path, and map positions across versions
    - _Requirements: 36.6, 11.3, 11.4_

  - [ ] 16.4 Register for push and route taps
    - Register the Push_Token after permission; open the notification's screen with `openScreen`
    - _Requirements: 36.5, 29.1_

  - [ ] 16.5 Upload pictures through pre-signed URLs
    - Face photos, own-book covers and paper-book photos
    - _Requirements: 36.7, 27.1_

  - [ ] 16.6 Add empty states
    - Once Open question 5 is settled, add the designed empty states to every screen whose data can be empty; keep the production build on the mock until then
    - _Requirements: 36.8_

  - [ ] 16.7 Leave out Sign in with Apple on Android
    - Hide "Continue with Apple" on the Sign_Up_Screen and Log_In_Screen when `Platform.OS === 'android'`
    - _Requirements: 36.9, 6.2_

- [ ] 17. Staging and the Demo_Seed
  - [ ] 17.1 Load the Demo_Seed into Staging
    - Build the Prototype's sample data with the app's seed builders and write it to the Database, including `corvid@mail.example`
    - _Requirements: 37.1_

  - [ ] 17.2 Add the staging-only dev routes
    - `POST /dev/clock` and `POST /dev/next-day` registered only when `ENVIRONMENT=staging`, with the Worker simulating the sample readers' days
    - _Requirements: 37.2, 37.3_

- [ ] 18. Operations and deployment
  - [ ] 18.1 Add error tracking and log retention
    - Report unexpected errors when a DSN is configured; set 30-day log retention, HSTS and HTTPS-only
    - _Requirements: 33.3, 39.1, 39.3_

  - [ ] 18.2 Write the deployment guide
    - `docs/deploy.md`: EthioDeploy setup (API and Worker services from the image, PostgreSQL and Redis add-ons, environment variables, domains) and the same on one fallback Host, with the move steps
    - _Requirements: 34.1, 34.2, 34.3, 34.4_

  - [ ] 18.3 Write the runbook and test a restore
    - `docs/runbook.md`: deploy, roll back, migrate, rotate secrets, restore a Backup into Staging and check it
    - _Requirements: 33.4_

  - [ ] 18.4 Write and run the smoke load test
    - 200 requests per second of a realistic call mix against Staging, compared with the latency budget
    - _Requirements: 32.1, 38.4_

- [ ] 19. Final checkpoint - Ensure all tests pass
  - Ensure all tests and the Contract_Suite pass, the deploy guide has been followed on Staging, and ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP.
- Each task references specific requirements for traceability.
- Property tests validate the 18 correctness properties in the design, each in its own test file with at least 100 runs.
- Open questions 2, 3, 5 and 6 of the requirements block tasks 10.6 (dictionary and places), 16.6 (empty states) and 4.1 and 15.3 (developer credentials); settle each before its task starts. Question 4 is settled (Resend). Question 1 is settled as WebSocket with the SSE fallback, so task 14.1 builds both.
- Task 7.5 needs the Gutenberg sources in `vendor/cread/scripts/books-src/` and the photographs in `../book covers/`.
- Tasks 5.1, 5.2 and 16.x are committed in the app repository with its conventions; the submodule pin in this repository moves forward after each.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "1.3"] },
    { "id": 2, "tasks": ["1.4", "2.1"] },
    { "id": 3, "tasks": ["2.2", "2.3"] },
    { "id": 4, "tasks": ["2.4", "3.1", "5.1"] },
    { "id": 5, "tasks": ["3.2", "5.2"] },
    { "id": 6, "tasks": ["3.3", "3.4", "3.5", "3.6", "4.1", "5.3"] },
    { "id": 7, "tasks": ["4.2", "7.1", "7.2", "7.3", "8.1"] },
    { "id": 8, "tasks": ["4.3", "7.4", "8.2"] },
    { "id": 9, "tasks": ["7.5", "7.6", "7.7", "8.3"] },
    { "id": 10, "tasks": ["8.4", "8.5", "8.6", "8.7", "9.1", "9.2", "10.1", "10.5"] },
    { "id": 11, "tasks": ["9.3", "9.4", "10.2", "10.3", "10.4", "10.6", "11.1"] },
    { "id": 12, "tasks": ["9.5", "9.6", "10.7", "11.2"] },
    { "id": 13, "tasks": ["11.3", "13.1", "14.1"] },
    { "id": 14, "tasks": ["13.2", "14.2", "15.1"] },
    { "id": 15, "tasks": ["13.3", "14.3", "15.2", "15.3", "15.4", "15.5"] },
    { "id": 16, "tasks": ["15.6", "15.7", "16.1", "16.2", "16.3", "16.4", "16.5", "17.1"] },
    { "id": 17, "tasks": ["16.6", "16.7", "17.2", "18.1", "18.2"] },
    { "id": 18, "tasks": ["18.3", "18.4"] }
  ]
}
```
