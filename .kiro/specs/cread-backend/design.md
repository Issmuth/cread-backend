# Design Document: cread-backend

## Overview

This feature builds the backend the Cread_App was designed for. The app already reaches every piece of server-shaped data through 22 typed repository interfaces (UI Requirement 74), served today by a Mock_Backend on the phone. The backend serves the same interfaces over HTTP, keeps the data in PostgreSQL, runs the timed rules in a worker, carries live updates, and delivers book texts and art from a CDN. The app swaps the Mock_Backend for a generic HTTP adapter, so no screen changes.

### Platform baseline

| Item | Choice | Consequence |
| --- | --- | --- |
| Runtime | Node.js 22 LTS, TypeScript `strict`, ES modules | Same language as the app, so the Shared_Core is imported, not ported |
| HTTP | Hono | Small, fast, typed routing; runs on plain Node with `@hono/node-server` |
| Database | PostgreSQL 16 (the Host's add-on) through Drizzle ORM and `drizzle-kit` migrations | Typed queries and SQL migrations in git; a plain `pg_dump` moves it to any host |
| Queue and cache | Redis (the Host's add-on), BullMQ, a Redis rate limiter, Redis pub/sub | Jobs, limits and live fan-out survive restarts and work across instances |
| Auth | Better Auth with its Drizzle adapter, email and password, Google, magic link (Apple at the iOS release) | Accounts and sessions live in our Database; the app keeps a bearer Session_Token |
| Email | Resend through its Node SDK, behind an `EmailSender` interface | Sign-in links, password resets, email confirmations and export notices; a later provider (Ferry Send) is one adapter |
| Objects | Cloudflare R2 (S3 API), public `books` bucket behind the CDN, private `uploads` bucket | No egress fees for book downloads; pre-signed uploads keep pictures off the API |
| Push | Expo push service through `expo-server-sdk` | One service for iOS and Android, matching the app's Expo stack |
| Tests | Vitest, fast-check, PGlite (in-process PostgreSQL), an in-memory Redis substitute | Fast, network-free tests on Windows without Docker |

Library versions are taken from their current stable releases when task 1 runs, and every API is checked against the library's own documentation at implementation time, not from memory. The design fixes boundaries and behaviour, not call signatures.

Research notes that shaped the design:

- The Host (EthioDeploy) runs long-lived containers built from a Git push or a Dockerfile, offers PostgreSQL 16, MySQL and Redis add-ons and always-on background workers, and documents no serverless functions, object storage, CDN, autoscaling, server region or WebSocket support. Hence a container API, a separate worker, external R2 storage, and an SSE fallback for the Live_Channel.
- The app's repository methods all return Promises of Shared_Core types and reject with five error codes. That shape maps onto one RPC route per method with no per-route design work, so a generic client can be built from `REPO_METHODS`.
- The Mock_Backend already implements every rule as TypeScript over an in-memory graph (about 3,000 lines in `cread/src/data/mock/`). Most rules are calls into pure engines (`streak`, `exchangeRules`, `raceGating`, `checkpoints`, `noteVisibility`, `wordScheduler`, `calendarDay`, `bookArt`). The server keeps those calls and replaces the graph reads and writes with transactional queries.

### Design principles

1. **One contract.** The server implements the same TypeScript interfaces as the Mock_Backend (`Repositories` from the Shared_Core). A route is a thin wrapper that validates arguments, opens a transaction, calls the service method and serialises the result.
2. **Rules live in the Shared_Core or in one server module.** Route handlers and jobs hold no rule. A timed rule (a lapse, a week close, a day close) is one function called by both the Worker and, when a reader's call needs it first, the service (Requirement 30.4).
3. **Time is injected.** Every function receives the Server_Clock and the reader's Reader_Time_Zone; nothing calls `Date.now()` directly.
4. **One transaction per call.** Every mutating RPC call runs in one database transaction, so a call either happens completely or not at all, and retries are safe.
5. **Host-agnostic.** The image, environment variables, a port and two Health_Endpoints are all a Host needs.
6. **Data out of band.** Book texts, covers, spines and Uploads go through the CDN and the Object_Store, never through the API process.

## Architecture

### Layering

```mermaid
flowchart TD
  subgraph App["cread/ (Expo app)"]
    Q["Query_Layer (TanStack Query)"]
    CA["Client_Adapter: HttpRepositories"]
    LC["Live client"]
    BK["Book cache"]
  end
  subgraph API["Cread_API (ROLE=api)"]
    RT["RPC router: POST /rpc/:repo/:method"]
    AU["Auth_Service routes (Better Auth)"]
    LV["/live (WebSocket or SSE)"]
    SV["Services: 22 repository implementations"]
    RL["Server rules: day close, week close, lapses, chat, seals"]
  end
  subgraph Core["Shared_Core (vendor/cread/src)"]
    D["domain types"]
    E["engines: streak, exchangeRules, raceGating, checkpoints, noteVisibility, wordScheduler, calendarDay, bookArt, textPipeline, pagination"]
  end
  subgraph WK["Worker (ROLE=worker)"]
    J["BullMQ processors + repeatable schedules"]
  end
  PG[("PostgreSQL 16")]
  RD[("Redis")]
  R2[("R2: books (public), uploads (private)")]
  CDN["Cloudflare CDN"]
  PS["Expo push service"]
  Q --> CA --> RT
  LC --> LV
  BK --> CDN --> R2
  RT --> SV --> RL
  SV --> E
  RL --> E
  E --> D
  SV --> PG
  RL --> PG
  AU --> PG
  LV <--> RD
  SV -- "Invalidation_Events" --> RD
  SV -- "enqueue" --> RD
  J --> RD
  J --> RL
  J --> PG
  J --> PS
  J --> R2
  SV -- "pre-signed URLs" --> R2
```

### Folder layout

```text
cread-backend/
  vendor/cread/              # git submodule of the app, pinned (Shared_Core source)
  src/
    config/                  # env schema, typed config
    shared/                  # the one alias into vendor/cread/src/{domain,engines}, boundary check
    api/                     # Hono app, middleware (request id, auth, time zone, rate limit, errors), health, version
    rpc/                     # route table from REPO_METHODS, argument schemas, dispatcher
    services/                # one module per repository: createXxxService(ctx) implements Repositories[K]
    rules/                   # server-only rules: dayClose, weekClose, lapses, raceClose, seals, chat, feed/inbox writers
    db/
      schema/                # Drizzle tables, one file per domain area
      migrations/            # drizzle-kit output, committed
      queries/               # shared query helpers (pages, visibility joins)
    auth/                    # Better Auth setup and its RPC bridge (AuthRepo methods)
    live/                    # Live_Channel server, Redis fan-out, event names
    jobs/                    # queue definitions, schedules, processors
    storage/                 # R2 client, pre-signed URLs, signed CDN URLs
    push/                    # Expo push sender and receipts
    worker.ts                # ROLE=worker entry
    server.ts                # ROLE=api entry
  tools/
    ingest/                  # Ingest_Tool: text pipeline, cover/spine cut, Cover_Strip, publish
    seed/                    # Demo_Seed loader for Staging
    loadtest/                # smoke load test
  test/                      # Vitest: unit, property, integration, contract
  docs/deploy.md, docs/runbook.md
  Dockerfile, .env.example
```

### Request lifecycle

1. The Client_Adapter posts `{ args }` to `/rpc/{repo}/{method}` with `Authorization: Bearer <Session_Token>`, `X-Time-Zone` and `X-Cread-Core`.
2. Middleware assigns the request id, checks the core version (426), authenticates the session (401), records a changed time zone, and applies the Rate_Limiter (429).
3. The dispatcher validates `args` with the method's schema (400 `invalid_input`).
4. The dispatcher opens a transaction and builds a `ServiceContext` `{ tx, clock, reader, zone, events, jobs, storage }`, calls `services[repo](ctx)[method](...args)`, and commits.
5. After commit, the collected Invalidation_Events are published to Redis and the collected jobs are enqueued, so that no event or job escapes a rolled-back transaction.
6. The result is sent as `{ ok: true, value }`, or a thrown `RepoError` as `{ ok: false, error }` with its status.

### Key design decisions

| # | Decision | Rejected | Why |
| --- | --- | --- | --- |
| D1 | RPC over HTTP, one route per contract method, generated from `REPO_METHODS` | REST resources; GraphQL; tRPC | The contract is already a method list with typed arguments; generic routes and a generic client make both sides trivial and keep them in lockstep |
| D2 | Shared_Core from a pinned git submodule of the app | Copying files; publishing an npm package | One source of truth with an explicit version, no publish step, and the commit hash doubles as the compatibility key (`X-Cread-Core`) |
| D3 | Services implement the `Repositories` interfaces themselves, per request | Separate DTO layer | The compiler checks the server against the exact contract the app uses |
| D4 | PostgreSQL with Drizzle | Prisma; raw SQL | Typed, close to SQL, light at runtime, migrations as SQL files, PGlite support for tests |
| D5 | Better Auth inside the API | Clerk; Auth0; hand-written auth | Accounts stay in our Database (portable, no per-user fee), supports email, Google, Apple and magic links, with an Expo client |
| D6 | BullMQ on the Host's Redis, Worker as a separate service | In-process timers; database cron | Durable, retried, observable jobs that survive restarts and run once across instances |
| D7 | Live_Channel sends invalidations, not data | Pushing full objects | The app already refetches by area after mutations (UI Requirement 74.7); reusing that keeps one data path and its access checks |
| D8 | WebSocket with SSE fallback, Redis pub/sub fan-out | Third-party realtime service | No extra vendor; SSE works through any HTTP proxy if the Host lacks WebSocket |
| D9 | R2 with pre-signed uploads and a CDN | Serving files from the API; Host disk | No egress fees, files never load the API, and nothing lives on the container's disk |
| D10 | Book_Versions under content-hashed keys, catalogue row switched in one transaction | Overwriting files | Immutable caching, atomic publishes, and safe re-ingest |
| D11 | Production accounts start empty; the Demo_Seed is Staging-only | Seeding every account | Real users must not see invented friends; the app needs empty states (Requirement 36.8) |
| D12 | Vitest with PGlite for tests | Docker Testcontainers | Runs on the user's Windows machine with no Docker, fast enough to run on every save |

## Components and Interfaces

### 1. Configuration (`src/config/`)

One schema validates the environment at start-up (Requirement 3). It exports a frozen, typed `Config`. Variables: `ROLE`, `ENVIRONMENT`, `PORT`, `PUBLIC_BASE_URL`, `DATABASE_URL`, `DATABASE_POOL_SIZE`, `REDIS_URL`, `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BOOKS_BUCKET`, `R2_UPLOADS_BUCKET`, `CDN_BASE_URL`, `CDN_SIGNING_KEY`, `AUTH_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `RESEND_API_KEY`, `EMAIL_FROM`, `EXPO_ACCESS_TOKEN`, `ALLOWED_CORE_COMMITS`, `ERROR_TRACKING_DSN` (optional), `LOG_LEVEL`.

### 2. Shared_Core bridge (`src/shared/`)

`tsconfig.json` maps `@core/*` to `vendor/cread/src/*`, and the app's own `@/` alias inside the vendored files to `vendor/cread/src/` for the compiler, the bundler and Vitest. Backend code imports the Shared_Core only from `@core/domain`, `@core/engines/*` and `@core/data/repositories*` (a lint rule). A boundary test walks the import graph of every Shared_Core module and fails on any runtime import of `react`, `react-native`, `expo*` or app folders other than `domain/`, `engines/` and `data/repositories/`; DOM globals fail the type check, since the backend compiles without the DOM library (Requirement 2.3). `GET /version` returns the submodule commit.

### 3. RPC layer (`src/rpc/`)

- `routeTable`: built from the Shared_Core's `REPO_METHODS` (imported from `vendor/cread/src/data/repositories/contract/methods.ts`, a pure module). Each entry is `{ repo, method, schema, public }`.
- `schemas`: one runtime schema per method's argument tuple. A type test asserts `Infer<schema>` equals `Parameters<Repositories[repo][method]>`, so a schema can never drift from the contract (Requirement 4.3).
- `dispatch(ctx, repo, method, args)`: calls the service and maps errors (Requirement 5).
- The 6 public methods (Requirement 4.6) skip session checks and get the Rate_Limiter's stricter auth limits.

### 4. Services (`src/services/`)

```ts
interface ServiceContext {
  readonly tx: Tx;                    // Drizzle transaction
  readonly clock: ServerClock;        // now(): Instant
  readonly reader: ReaderId | null;   // null on public methods
  readonly zone: string;              // Reader_Time_Zone
  readonly events: EventSink;         // Invalidation_Events, published after commit
  readonly jobs: JobSink;             // jobs, enqueued after commit
  readonly storage: StorageClient;    // pre-signed and signed URLs
}
type ServiceFactory<K extends RepoName> = (ctx: ServiceContext) => Repositories[K];
```

One module per repository, mirroring `cread/src/data/mock/repos/*.ts`: the same engine calls, with graph reads and writes replaced by queries. Writes that the mock did in one `mutate()` run in the call's transaction. Row-level locks (`SELECT ... FOR UPDATE`) protect the counters that concurrent calls touch: a reader's streak row, a race's standings, a Swap_Request count.

### 5. Server rules (`src/rules/`)

| Rule | Called by | Mock source |
| --- | --- | --- |
| `closeReaderDay(reader, day)`: Missed_Day, automatic Freeze, Lapsed_Screen flag | Worker day-close; ReadingRepo on first call of a day | `repos/streak.ts`, `nextDay.ts` |
| `closeCohortWeek(cohort, weekEnd)`: moves, XP reset, Inbox_Items, re-forming | Worker week-close; LeagueRepo when overdue | `repos/league.ts` (`closeWeeks`, `moved`) |
| `closeRace(race)`: results, seals | Worker race-close; RaceRepo when overdue | `repos/race.ts` |
| `lapseRequests(now)`, `lapseSwaps(now)` | Worker; ExchangeRepo, SwapRepo when overdue | `engines/exchangeRules.ts` |
| `pressSeals(reader)` | after page, race and finish writes | `repos/seal.ts` |
| `writeInbox(...)`, `writeFeed(...)` | every service that creates items | `repos/inbox.ts`, `repos/feed.ts` |
| `chooseWeeklyHunt(week)` | Worker before the week | `seed/hunt.ts` shape |

### 6. Auth (`src/auth/`)

Better Auth is mounted at `/auth/*` with the Drizzle adapter, the bearer-token plugin for mobile, email and password, the Google provider, magic links and email verification. The first release is Android only, so the Apple provider is added with the iOS release; until then `signInWithProvider('apple')` rejects with `invalid_input`. The AuthRepo methods are served as RPC_Routes that call Better Auth's server API, so the app keeps one transport:

| AuthRepo method | Server behaviour |
| --- | --- |
| `signUp`, `logIn` | Create or verify credentials; return `Session` and a Session_Token (the Client_Adapter stores the token) |
| `signInWithProvider` | Exchange the Google ID token from the app's native Google sign-in for a session; `apple` rejects with `invalid_input` until the iOS release |
| `requestPasswordReset`, `requestSignInLink` | Email a 15-minute single-use link; same answer for unknown emails |
| `updateAccount` | Email change through confirmation; password change revokes other sessions |
| `accountEmail` | Current and unconfirmed email |
| `requestExport`, `deletionSummary`, `deleteAccount` | Enqueue export; count rows; revoke sessions and enqueue deletion |

### 7. Live_Channel (`src/live/`)

`GET /live` upgrades to WebSocket when the Host allows it, and otherwise serves `text/event-stream`. The client authenticates with the Session_Token on connect. Each instance subscribes to the Redis channel `live:{readerId}` for its connected readers. Events are `{ areas: QueryArea[] }`, where `QueryArea` is a top-level key of the app's query key module (`cread/src/query/keys.ts`: `auth`, `profile`, `catalogue`, `shelf`, `reading`, `streak`, `quest`, `inbox`, `race`, `checkpoint`, `league`, `note`, `word`, `club`, `friend`, `feed`, `exchange`, `swap`, `chat`, `place`, `seal`, `settings`). A heartbeat goes out every 25 seconds.

### 8. Jobs (`src/jobs/`)

| Job | Schedule | Idempotency key |
| --- | --- | --- |
| `day-close` | every 15 min: zones whose local midnight passed | `(reader, localDay)` |
| `week-close` | every 15 min: cohorts whose Monday 09:00 passed | `(cohort, weekEnd)` |
| `race-close` | every 15 min | `(race)` |
| `exchange-lapse` | every 15 min | `(request or swap)` |
| `read-along-notice` | hourly: zones at 08:00 on an entry date | `(readAlong, entryDate, reader)` |
| `daily-part-notice` | hourly: readers whose morning time passed | `(reader, localDay)` |
| `weekly-hunt` | Sundays 12:00 UTC | `(week)` |
| `push-send`, `push-receipts` | on demand; receipts every 15 min | ticket id |
| `export-build`, `account-delete` | on demand | `(reader, requestId)` |
| `upload-cleanup` | daily | `(upload)` |
| `backup` | nightly 02:00 UTC | `(date)` |

Processors call the rules of component 5 in their own transactions.

### 9. Storage (`src/storage/`)

- Public `books` bucket, keyed by Book_Version: `books/{bookId}/{hash}/text.json`, `cover.jpg`, `spine.jpg`. These are served at `CDN_BASE_URL` with immutable caching.
- Private `uploads` bucket: `uploads/{readerId}/{uuid}.{ext}`. These are written through pre-signed PUT URLs (10 minutes, content type and length fixed) and read through signed CDN URLs (7 days).
- `uploads.requestUrl(kind, type, size)` and `uploads.confirm(key)` are exposed as two RPC extensions beside the contract (`/rpc/uploads/*`), added to the Client_Adapter.

### 10. Push (`src/push/`)

The service holds the `push_tokens(reader, token, platform, updatedAt)` table. The sender batches messages in chunks of up to 100, stores tickets, and checks receipts every 15 minutes, deleting `DeviceNotRegistered` tokens. Every notification carries `{ screen, params }`, so a tap opens the right screen through the app's `openScreen`.

### 11. Ingest_Tool (`tools/ingest/`)

`npm run ingest -- <bookId> [--source <file>] [--image <file>]` does the following:

1. Builds the text with the Shared_Core `textPipeline` and `pagination`, and checks it.
2. Cuts the cover and spine by the book table (ported from `cread/scripts/build-spines.py` to Node with `sharp`, keeping its constants).
3. Works out the Cover_Strip.
4. Hashes the outputs, uploads any key not yet present, and updates the `books` row and `book_versions` in one transaction.

`--all` imports the app's catalogue (Requirement 10.6).

### 12. Client_Adapter (in `cread/`, Requirement 36)

- `src/data/http/HttpRepositories.ts`: for every `REPO_METHODS` entry, a function that posts `args`, decodes `{ ok, value | error }`, throws `RepoError(code)`, retries reads on `unavailable` (3 tries, backoff), and signs out on `401`.
- `src/data/http/session.ts`: Session_Token in `expo-secure-store`.
- `src/data/http/live.ts`: the Live_Channel client, mapping areas to `queryClient.invalidateQueries({ queryKey: [area] })`.
- `src/data/http/bookCache.ts`: downloads a Book_Version once into the app's documents directory, and loads it through the same `BundledBook` path as bundled books.
- `registry.ts`: `EXPO_PUBLIC_BACKEND=http|mock` chooses the implementation.

## Data Models

Tables mirror the Mock_Backend's graph (`cread/src/data/mock/graph.ts`) one area at a time. All ids are text (the Shared_Core's branded ids), times are `bigint` epoch milliseconds (`Instant`), and dates are `date` (`ISODate`).

| Area | Tables (key columns) | Main indexes |
| --- | --- | --- |
| Auth | Better Auth `user`, `session`, `account`, `verification` | as generated |
| Readers | `readers(id, user_id, name, name_lower, face, reader_no, member_since, time_zone, onboarding_done, deleted_at)`, `blocks(blocker, blocked)` | unique `name_lower`; `blocks(blocked)` |
| Catalogue | `books(id, title, author, surname, year, pages, read_minutes, description, h, cloth, title_colour, current_version, chapters)`, `book_versions(book_id, hash, text_url, cover_url, spine_url, strip jsonb, published_at)`, `featured(variant, week, theme, book_ids)`, `drawers(id, variant, book_ids)`, `first_books(variant, book_ids)` | trigram on `title`, `author`; `book_versions(book_id)` |
| Library | `shelf_entries(reader, book_id, shelf, position, added_at)`, `reading_states(reader, book_id, furthest_page, position_offset, last_turn_at, finished_on, daily_parts)`, `page_log(reader, day, book_id, pages)`, `active_minutes(reader, day, minutes)`, `borrowed_on(reader, book_id, day)` | PK `(reader, book_id)`; `page_log(reader, day)` |
| Streak and XP | `streaks(reader, freezes, longest, xp_balance)`, `streak_days(reader, day, kind)`, `xp_log(reader, at, amount, source)` | PK `(reader, day)` |
| League | `cohorts(id, league, zone, week_ends_at)`, `cohort_members(cohort, reader, xp)`, `league_results(reader, week_end, rank, from, to, dismissed)` | `cohorts(week_ends_at)`; unique `cohort_members(reader)` |
| Races and checkpoints | `races(id, book_id, started_by, state, length, rules, started_at, ends_on)`, `race_readers(race, reader, joined_at, invited)`, `checkpoints(id, book_id, page, race, set_by, question jsonb, answer_index)`, `checkpoint_answers(checkpoint, reader, at, right)`, `race_results(race, reader, place, finished_on)` | `race_readers(reader)`; `checkpoints(book_id, page)` |
| Quests | `quest_progress(reader, day, quest, progress)`, `hunts(week, book_id, lines jsonb)`, `hunt_found(reader, line)` | PK `(reader, day, quest)` |
| Social | `friendships(a, b, since)`, `friend_requests(id, from, to, at, state)`, `invite_codes(code, reader, at)`, `feed_items(id, actor, kind, payload, at)`, `kudos(item, reader)`, `nudges(from, to, day)` | `friendships(b)`; `feed_items(actor, at desc)` |
| Clubs | `clubs(id, name, book_id, schedule, open, created_by)`, `club_members(club, reader, notify_new_notes, joined_at)`, `club_places(club, place)`, `read_alongs(id, club, book_id, starts_on)`, `read_along_members(id, reader)`, `read_along_read(id, reader, date)` | `club_members(reader)` |
| Notes | `notes(id, book_id, author, page, offset, text, audience, club, last_page, at)`, `note_kudos(note, reader)` | `notes(book_id, page)` |
| Words | `dictionary(word, entry jsonb)`, `saved_words(reader, word, book_id, page, rating, due_on)` | PK `(reader, word)`; `saved_words(reader, due_on)` |
| Exchange | `paper_books(id, owner, catalogue_id, title, author, year, condition, edition, open_to_swap, cover jsonb, spine jsonb, added_on)`, `swap_requests(id, from, to, book_id, offered_id, made_at, state)`, `swaps(id, no, request_id, a, b, agreed_at, state, handovers jsonb, done_at)`, `chat_entries(id, swap, author, kind, body jsonb, at)`, `meet_ups(swap, proposal_id, day, time, place, state)` | `swap_requests(from, state)`; `swaps(a)`, `swaps(b)`; `chat_entries(swap, at)` |
| Places | `saved_places(reader, name, place jsonb)`, `place_cache(query, results jsonb, at)` | PK `(reader, name)` |
| Seals | `seals_pressed(reader, seal, pressed_on)` | PK `(reader, seal)` |
| Inbox | `inbox_items(id, reader, kind, message jsonb, action jsonb, at, read)` | `inbox_items(reader, at desc)` |
| Settings | `settings(reader, privacy jsonb, notifications jsonb)` | PK `reader` |
| Platform | `push_tokens(reader, token, platform, updated_at)`, `uploads(key, reader, kind, type, size, confirmed_at, referenced)`, `moderation_queue(id, reporter, subject_kind, subject_id, snapshot jsonb, at, state)`, `idempotency(key, at)` | `push_tokens(reader)`; `uploads(referenced, confirmed_at)` |

Derived values (streak length, Race_Position, ranks, quest progress, seal progress) are computed with the Shared_Core engines from these rows, not stored, except where the Reference_Implementation stores them (longest streak, pressed seals, race results).

## Correctness Properties

*A property is a characteristic or behaviour that should hold true across all valid executions of a system: a formal statement about what the system should do. Properties bridge human-readable specifications and machine-verifiable correctness guarantees.*

Reflection on the prework: the requirements gave about 60 testable criteria. Engine rules already property-tested in the app (streak values, Exchange_Rules invariants, Race_Position gating, checkpoint soundness, note visibility, Word_Scheduler dates, pagination round trips) are not repeated here. Here they are tested only as parity: the server's stored data fed to the same engine gives the same answer as the Reference_Implementation. The properties below cover what the server adds: transport, persistence under retries and concurrency, time zones, the timed rules, fan-out, ingest and deletion.

### Property 1: The route table is the contract

*For any* repository name and method name, an RPC_Route SHALL exist exactly when the pair is in `REPO_METHODS`, and a call to any other pair SHALL answer `404` with code `not_found`.

**Validates: Requirements 4.1**

### Property 2: Values survive the wire

*For any* value of a Shared_Core response type produced by the generators of the contract tests, serialising it on the server and decoding it in the Client_Adapter SHALL give a deeply equal value, with `Instant`s as integers and `ISODate`s unchanged.

**Validates: Requirements 4.2, 4.4**

### Property 3: Error codes round trip

*For any* `RepoError` code and message thrown by a service, the HTTP status SHALL be the one Requirement 5.1 assigns, and the Client_Adapter SHALL reject with a `RepoError` of the same code. *For any* other thrown value, the status SHALL be 500 and the code `unavailable`.

**Validates: Requirements 5.1, 5.2**

### Property 4: Page turns count once

*For any* sequence of `recordPageTurn` calls for one reader and book, including repeats, reorderings and concurrent duplicates, the pages logged for the book SHALL equal the highest page reported minus the Furthest_Page before the sequence, and repeating any call SHALL change nothing.

**Validates: Requirements 12.2, 12.3**

### Property 5: Local days follow the reader's zone

*For any* instant and any IANA time zone, the Local_Day the server assigns SHALL equal the Shared_Core's calendar date of that instant in that zone. *For any* run of the day-close job over a span of instants, each reader's day SHALL close exactly once, after the reader's local midnight and never before.

**Validates: Requirements 8.3, 13.3**

### Property 6: Streak parity with the engine

*For any* page log and freeze history of a reader, the streak, longest streak, Open_Missed_Day and Freezes the Cread_API returns SHALL equal what the Shared_Core's Streak_Engine computes from the same days in the reader's zone.

**Validates: Requirements 13.1, 13.4**

### Property 7: Freezes never overdraw

*For any* sequence of buy and spend calls, the Freezes in store SHALL stay between 0 and 2, the XP_Balance SHALL never go below 0 and SHALL fall by exactly 200 per purchase, and a spend SHALL succeed only while an Open_Missed_Day exists.

**Validates: Requirements 13.2**

### Property 8: Week close keeps cohorts whole and fair

*For any* set of cohorts with XP, closing a week SHALL leave every reader in exactly one cohort of at most 30 readers, SHALL move up only readers ranked 1 to 10 with XP above 0, SHALL move down only readers ranked 26 or lower, SHALL keep every league on the ladder Paper to Gilt, and SHALL set every reader's XP to 0. Closing the same week twice SHALL change nothing the second time.

**Validates: Requirements 14.3, 14.5, 30.2**

### Property 9: No answer before passing

*For any* Checkpoint and reader, no RPC response to that reader SHALL contain the Checkpoint's answer index until the reader has passed it. *For any* race, no reader's Race_Position SHALL pass their first unpassed Checkpoint.

**Validates: Requirements 15.1, 15.2**

### Property 10: Exchange invariants under concurrency

*For any* interleaving of concurrent ask, withdraw, answer, lapse and handover calls, no reader SHALL hold more than 3 open Swap_Requests or more than one to the same owner. Every paper book SHALL have exactly one owner at every commit. A request or Swap SHALL lapse exactly when 7 days have passed since it was made or agreed.

**Validates: Requirements 21.3, 21.4, 21.5**

### Property 11: Blocking hides both ways

*For any* two readers where one blocks the other, neither SHALL appear in the other's friends, feed, notes, suggestions, search results or Paper_Shelf browsing after the block, and any Swap between them SHALL be called off.

**Validates: Requirements 17.2, 20.3, 20.6**

### Property 12: Jobs are idempotent

*For any* scheduled job and any instant, running the job twice at that instant SHALL leave the Database, the Inbox_Items and the queued pushes exactly as after one run.

**Validates: Requirements 30.2**

### Property 13: Events reach the right readers

*For any* set of connected readers spread over any number of Cread_API instances, and any Invalidation_Event addressed to a set of readers, every addressed connected reader SHALL receive the event exactly once and no other reader SHALL receive it. No event SHALL be published for a transaction that rolled back.

**Validates: Requirements 28.2, 28.3**

### Property 14: Ingest is atomic and idempotent

*For any* book source, publishing it twice SHALL produce the same Book_Version hash and SHALL leave the Catalogue unchanged the second time. *For any* read of the Catalogue during a publish, the `text_url`, `cover_url` and `spine_url` returned SHALL all belong to one Book_Version.

**Validates: Requirements 10.4, 10.5**

### Property 15: Positions survive re-ingest

*For any* reading position offset in one Book_Version and any newer Book_Version of the same book whose text differs only in removed or inserted paragraphs, mapping the position through the Shared_Core's pagination SHALL land on the same paragraph, or on the next one when that paragraph was removed.

**Validates: Requirements 11.4**

### Property 16: Rate limits hold in every window

*For any* sequence of request times for one key, the Rate_Limiter SHALL allow no more than its limit within any window of its length, and SHALL answer `limit_reached` with a `Retry-After` no earlier than the moment a request would be allowed again.

**Validates: Requirements 5.3, 6.6, 31.2**

### Property 17: Deletion leaves no trace

*For any* reader with any data, after the deletion job no table SHALL reference the reader's id. The exceptions are kept notes and chat entries, which SHALL show the author as "A former reader". No list, search or suggestion SHALL return the reader from the moment of the request.

**Validates: Requirements 7.3, 7.4**

### Property 18: Uploads stay private

*For any* Upload and reader, a signed URL for the Upload SHALL be issued only to the owner and to readers allowed to see the object it belongs to. Any unconfirmed or unreferenced Upload SHALL be deleted within a day after 24 hours.

**Validates: Requirements 27.3, 27.4**

## Error Handling

| Situation | Response | Requirement |
| --- | --- | --- |
| Missing, expired or revoked Session_Token | `401`; the app signs out to the Log_In_Screen | 4.6, 36.1 |
| App core version not allowed | `426`; the app asks for an update | 4.7 |
| Argument fails its schema | `400 invalid_input` with the failing path | 4.3 |
| Unknown book, reader, race, request | `404 not_found` | 5.1 |
| Taken reader name or email, request already answered | `409 conflict` | 5.1, 6.1 |
| Exchange_Rules limit, rate limit, Freeze store full | `429 limit_reached` (+ `Retry-After` for rate limits) | 5.3, 21.3 |
| Freeze with no Open_Missed_Day, other refused rule | the Reference_Implementation's code | 5.4 |
| Database or Redis unreachable | `503 unavailable`; `/readyz` 503; reads retried by the app | 5.1, 33.2 |
| Unexpected exception | `500 unavailable`, logged with stack, reported to error tracking | 5.2, 33.3 |
| Serialisation failure of a transaction | retried by the dispatcher up to 3 times, then `503 unavailable` | 12.3 |
| Job failure | retried 5 times with backoff, then kept failed for inspection | 30.3 |
| Push ticket or receipt error | logged; `DeviceNotRegistered` deletes the token | 29.3 |
| Live_Channel dropped | the app reconnects with backoff and refetches active queries | 28.4 |

## Testing Strategy

### Tooling

Tests use Vitest and fast-check. Integration tests run against PGlite with the real Migrations applied and an in-memory Redis substitute. A test helper builds a full `ServiceContext` with a pinned Server_Clock and a recorded EventSink and JobSink. The Shared_Core's contract helpers are imported from `vendor/cread`.

### Property tests

Each of the 18 correctness properties has its own test file with at least 100 runs. Properties 4, 10 and 13 run concurrent calls against PGlite and against a live PostgreSQL in CI where available, since in-process PostgreSQL serialises connections differently.

### Contract tests

The Contract_Suite (`describeRepoContract` with `REPO_CONTRACT_CASES`) runs against the Cread_API through the Client_Adapter. The adapter uses an in-process fetch to the Hono app, seeded with the Demo_Seed and a pinned clock. The same cases run against the Mock_Backend in the app's own test run (Requirement 35).

### Example and integration tests

- Every RPC_Route: one success and each documented error.
- Auth flows with the email provider stubbed: sign-up, log-in, links, email change and sessions.
- Each job: with a pinned clock moved across its boundary.
- The Live_Channel: WebSocket and SSE.
- Uploads: against a local S3-compatible stub.
- The Ingest_Tool: on the app's 10 bundled texts, checking that the published `BundledBook` equals the app's generated JSON.

### Manual and staging checks

- The Staging Demo_Seed walkthrough with the app pointed at Staging.
- The smoke load test against the budget of Requirement 32.
- A Backup restore drill.
- Push delivery on a physical Android and iOS phone.
