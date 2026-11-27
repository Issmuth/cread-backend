# Requirements Document

## Introduction

Cread is a community reading app that turns reading public-domain classics into a daily habit shared with friends (see `README.md`). The Expo app in `cread/` was built by the `cread-ui-port` spec with every piece of server-shaped data behind 22 typed repository interfaces, served for now by a local Mock_Backend on the phone.

This feature builds the real backend in `cread-backend/`: an HTTP service and a background worker in TypeScript on Node.js, with PostgreSQL, Redis, Cloudflare R2 object storage behind its CDN, and Expo push notifications. It serves exactly the Repository_Contract the app already calls, enforces the reading, streak, race, league and exchange rules on the server, delivers book texts and art, and carries live updates. It also adds the small client adapter in the app that replaces the Mock_Backend with this service, so screens do not change.

### Paths

- `cread-backend/` is the root of this repository, so `cread-backend/src/` is this repository's `src/`.
- `cread/` is the sibling Expo app repository at `../cread/` relative to this repository. Its spec is `cread/.kiro/specs/cread-ui-port/`, cited below as "UI Requirement N" (for example UI Requirement 28 is that spec's Requirement 28: Streak and missed day).
- `vendor/cread/` is a git submodule of `cread/` inside this repository, pinned to one commit, from which the Shared_Core is compiled.
- `../book covers/` holds the user's cover and spine photographs, and `cread/scripts/books-src/` the Project Gutenberg source files the Ingest_Tool reads.
- `README.md` is the product description at `../README.md`.

### Scope decisions recorded from the user

- Stack (approved 27 Nov 2026): Node.js 22 with TypeScript and the Hono web framework; PostgreSQL 16 through the Drizzle ORM; Redis for the Job_Queue (BullMQ), rate limits and Live_Channel fan-out; Better Auth for accounts and sessions; Cloudflare R2 with its CDN for book texts, covers, spines and uploads; Expo's push service for notifications; Resend for transactional email (chosen 27 Nov 2026).
- Live updates: built over WebSocket, assuming the Host supports it (decided 27 Nov 2026); the server-sent-events fallback of Requirement 28 stays, so a Host without WebSocket, or a move to a fallback Host, needs no client change.
- Platforms: the first release is Android only (decided 27 Nov 2026). Sign in with Apple is deferred to the iOS release; until then the service offers email and password, Google and emailed sign-in links.
- Email: Resend sends sign-in links, password resets, email confirmations and export notices behind one sender interface. Ferry Send (`ferry.et`), an Ethiopian service still being built, is the intended later replacement once it launches with published limits and its terms allow app-generated mail.
- Host: EthioDeploy (`ethiodeploy.com`) first, as one web service (the Cread_API) and one background worker (the Worker) built from one Dockerfile, with its managed PostgreSQL and Redis add-ons. Railway, Render, Fly.io, DigitalOcean App Platform or a Coolify server are the fallbacks, so nothing may depend on a host-specific feature.
- Contract: the backend serves the app's Repository_Contract unchanged. Where a rule is not written in the `cread-ui-port` requirements, the Mock_Backend in `cread/src/data/mock/` is the Reference_Implementation, and the Contract_Suite run against both decides parity.
- Shared code: the domain types and pure engines of the app (`cread/src/domain/`, `cread/src/engines/`) are imported by the backend from the pinned submodule rather than copied or rewritten.
- Book content: book texts are prepared offline by the Ingest_Tool from local Project Gutenberg files and served from the CDN. The service never fetches from Project Gutenberg on demand.

### Out of scope

- An admin web console. Operators use the Ingest_Tool, SQL migrations and the database tools of the Host.
- Payments, subscriptions and in-app purchases.
- Changing any screen of the app beyond the client adapter of Requirement 36 and the empty states named there as a dependency.
- Direct messages between readers outside an agreed Swap (the app has none).

### Assumptions

- Every reader's phone sends its IANA time zone (for example `Africa/Addis_Ababa`), and local calendar days are counted in it.
- League cohorts hold up to 30 readers (UI Requirement 49), formed from readers in the same time zone where possible.
- The Prototype's sample people and their history (Irisftw, PixelPioneer, the Night Shift club and the rest) exist only in the Demo_Seed for Staging. Production accounts start empty.

### Open questions (to settle before the tasks that depend on them)

1. In which region are the Host's servers, and does it in fact support WebSocket connections? (Built over WebSocket by decision; Requirement 28 falls back to server-sent events if not.)
2. Which dictionary dataset, under which licence, backs the WordRepo? (Requirement 18.)
3. Which place-search provider backs the PlaceRepo, under which usage policy? (Requirement 23.)
4. Settled 27 Nov 2026: Resend, with a custom sending domain carrying SPF and DKIM records. Its free tier (about 3,000 emails a month, 100 a day) is to be confirmed on Resend's pricing page before launch. (Requirement 6.)
5. Who designs the empty states the app needs once accounts start empty? (Requirement 36.)
6. The Google developer credentials for sign-in and the Play Store account for push (Apple's are needed only for the iOS release).

## Glossary

- **Cread_App**: the Expo React Native app in `cread/`.
- **Cread_API**: the HTTP service of this repository, a long-running Node.js process serving the RPC_Routes, the Auth_Service routes, the Live_Channel and the Health_Endpoints.
- **Worker**: the background process of this repository that runs the Job_Queue's jobs and the scheduled jobs. Built from the same image as the Cread_API with a different start command.
- **Host**: the platform the Cread_API and the Worker run on (EthioDeploy first).
- **Database**: the PostgreSQL 16 database of the Host, reached only through Drizzle.
- **Redis**: the Redis instance of the Host, used by the Job_Queue, the Rate_Limiter and the Live_Channel fan-out. It holds no data that cannot be rebuilt.
- **Object_Store**: Cloudflare R2. The `books` bucket is public through the CDN; the `uploads` bucket is private.
- **CDN**: Cloudflare's network in front of the public bucket.
- **Shared_Core**: the domain types (`cread/src/domain/`), pure engines (`cread/src/engines/`) and repository contract (`cread/src/data/repositories/`, its interfaces, errors and method table) of the Cread_App, compiled into the backend from `vendor/cread/`.
- **Repository_Contract**: the 22 repository interfaces of the Cread_App (`cread/src/data/repositories/`), their method list (`REPO_METHODS`) and the typed error codes `unavailable`, `not_found`, `conflict`, `limit_reached` and `invalid_input`.
- **Reference_Implementation**: the Mock_Backend of the Cread_App (`cread/src/data/mock/`), whose behaviour the Cread_API reproduces where the `cread-ui-port` requirements are silent.
- **Contract_Suite**: the app's reusable contract tests (`describeRepoContract` and `REPO_CONTRACT_CASES`), run against both the Reference_Implementation and the Cread_API.
- **RPC_Route**: one HTTP route per Repository_Contract method, `POST /rpc/{repo}/{method}`.
- **Client_Adapter**: the module in the Cread_App that implements the Repository_Contract by calling the RPC_Routes (`HttpRepositories`).
- **Auth_Service**: Better Auth mounted in the Cread_API, storing users, accounts and sessions in the Database.
- **Session_Token**: the bearer token the Auth_Service issues on sign-in, kept on the phone in secure storage.
- **User**: the signed-in reader on whose behalf a call is made.
- **Other_Reader**: any reader other than the User.
- **Reader_Time_Zone**: the IANA time zone the Cread_App last sent for a reader.
- **Local_Day**: a calendar date in a Reader_Time_Zone.
- **Server_Clock**: the one source of the current time inside the Cread_API and the Worker, injectable so tests can pin it.
- **Job_Queue**: BullMQ queues in Redis, consumed by the Worker.
- **Live_Channel**: the authenticated connection over which the Cread_API tells a phone which data changed.
- **Invalidation_Event**: a message on the Live_Channel naming the query areas of the Cread_App's Query_Layer to refetch (for example `chat`, `inbox`, `race`).
- **Push_Service**: Expo's push notification service.
- **Push_Token**: an Expo push token registered by a phone for a reader.
- **Ingest_Tool**: the command-line tool of this repository that prepares a book (text, Canonical_Pages, headings, cover, spine, Cover_Strip) and publishes it.
- **Catalogue**: the books the service offers, stored in the Database with links to their content in the Object_Store.
- **Book_Version**: one published, immutable build of a book's text and art, addressed by a content hash.
- **Cover_Strip**: the window of a cover a spine-less book's Spine shows, with its colour, ink and label flag (`CoverStrip` in the Shared_Core).
- **Upload**: a picture a reader takes or attaches (face photo, own-book cover, paper-book photo), stored in the private bucket.
- **Rate_Limiter**: per-reader and per-address request limits kept in Redis.
- **Health_Endpoints**: `GET /healthz` (process alive) and `GET /readyz` (Database and Redis reachable).
- **Migration**: a versioned SQL schema change generated and applied by Drizzle.
- **Backup**: a compressed `pg_dump` of the Database copied to the Object_Store.
- **Staging**: a second deployment with its own Database, Redis and buckets, seeded with the Demo_Seed.
- **Demo_Seed**: the Prototype's sample data (UI Requirement 77) loaded into Staging.
- **Moderation_Queue**: the table of reports on readers, notes and chat entries awaiting review.
- **Export_Bundle**: the archive of a reader's data produced on request.
- **Exchange_Rules**, **Checkpoint**, **Race_Position**, **Streak_Engine**, **Lit_Day**, **Missed_Day**, **Freeze**, **Open_Missed_Day**, **XP_Balance**, **Friend_Streak**, **Word_Scheduler**, **Hunt_Line**, **Paper_Shelf**, **Swap_Request**, **Swap**, **Meet_Up**, **Canonical_Page**, **Furthest_Page**, **Text_Pipeline**, **Content_Variant**, **Feed_Item**, **Inbox_Item**, **Query_Layer**, **Local_Store**, **Mock_Backend**, **Seed_Data**, **Screen_Gallery**, **Sign_Up_Screen**, **Log_In_Screen**, **Lapsed_Screen**, **Account_Screen**, **Delete_Sheet**: as defined in the `cread-ui-port` glossary.

## Requirements

### Requirement 1: Project foundation

**User Story:** As a developer, I want one TypeScript project with a clear layout and the same quality gates as the app, so that every later task builds on a consistent base.

#### Acceptance Criteria

1. THE repository SHALL hold one Node.js 22 TypeScript project with `strict` mode, ES modules, a lockfile, and the folders `src/api/`, `src/rpc/`, `src/services/`, `src/db/`, `src/jobs/`, `src/live/`, `src/auth/`, `src/storage/`, `src/push/`, `src/config/`, `src/shared/`, `tools/` and `test/`.
2. THE repository SHALL provide the scripts `dev`, `build`, `start:api`, `start:worker`, `typecheck`, `lint`, `test`, `db:generate`, `db:migrate` and `ingest`.
3. THE repository SHALL lint with ESLint and format consistently, and SHALL forbid `any`, `@ts-ignore` and default exports outside entry points.
4. THE repository SHALL build one container image from a committed `Dockerfile` whose start command is chosen by an environment variable (`ROLE=api` or `ROLE=worker`).
5. THE repository SHALL keep `.kiro/` in git and SHALL keep `.env*` files, keys and Backups out of git.

### Requirement 2: Shared core from the app

**User Story:** As a developer, I want the backend to use the app's own domain types and rule engines, so that the client and the server can never disagree about a type or a rule.

#### Acceptance Criteria

1. THE repository SHALL include `cread/` as the git submodule `vendor/cread/`, pinned to one commit.
2. THE backend SHALL import the Shared_Core only from `vendor/cread/src/domain/`, `vendor/cread/src/engines/` and the non-test modules of `vendor/cread/src/data/repositories/`, through one alias, and SHALL import no other file of the Cread_App outside its tests.
3. IF a Shared_Core module imports React, React Native, Expo, a DOM API or an app module outside `src/domain/`, `src/engines/` and `src/data/repositories/` (other than type-only imports), THEN THE build SHALL fail with the module named.
4. THE Cread_API SHALL report the pinned Shared_Core commit in `GET /version`, and THE Client_Adapter SHALL send its own Shared_Core commit in the `X-Cread-Core` header of every call.
5. WHEN the pinned commit changes, THE Contract_Suite SHALL pass before the change is merged.

### Requirement 3: Configuration and secrets

**User Story:** As an operator, I want every setting to come from the environment and be checked at start-up, so that the same image runs on any Host and fails fast when misconfigured.

#### Acceptance Criteria

1. THE Cread_API and THE Worker SHALL read every setting from environment variables: Database URL, Redis URL, Object_Store endpoint, bucket names and keys, CDN base URL, Auth_Service secret and provider credentials, email provider key, Expo access token, public base URL, allowed app versions and the environment name (`development`, `staging`, `production`).
2. WHEN the process starts, THE configuration module SHALL validate every variable against a schema, and IF one is missing or malformed, THEN the process SHALL exit with a message naming the variable and SHALL not serve requests.
3. THE repository SHALL commit an `.env.example` listing every variable without values.
4. THE Cread_API SHALL never write a secret, a Session_Token or a password to a log.

### Requirement 4: RPC transport

**User Story:** As the app, I want one predictable HTTP route per repository method, so that the client adapter is generic and every method of the contract is served.

#### Acceptance Criteria

1. THE Cread_API SHALL serve one RPC_Route `POST /rpc/{repo}/{method}` for every method in the Repository_Contract's `REPO_METHODS`, and SHALL answer `404` with code `not_found` for a repository or method not in it.
2. THE request body SHALL be a JSON object `{ "args": [...] }` holding the method's arguments in order, and THE response body SHALL be `{ "ok": true, "value": ... }` holding the method's resolved value, or `{ "ok": false, "error": { "code", "message" } }`.
3. THE Cread_API SHALL validate the arguments of every RPC_Route against a runtime schema whose inferred type the build checks against the Repository_Contract's parameter types, and IF validation fails, THEN it SHALL answer with code `invalid_input` and the failing path.
4. THE Cread_API SHALL serialise every value with plain JSON, so that `Instant`s are epoch milliseconds and `ISODate`s are `YYYY-MM-DD` strings exactly as in the Shared_Core.
5. THE Cread_API SHALL attach a request id to every response (`X-Request-Id`) and to every log line written while handling it.
6. THE Cread_API SHALL require a valid Session_Token on every RPC_Route except the ones the Auth_Service opens to signed-out callers (`auth.signUp`, `auth.logIn`, `auth.signInWithProvider`, `auth.requestPasswordReset`, `auth.requestSignInLink`, `profile.checkName`), and IF the token is missing, expired or revoked, THEN it SHALL answer `401` with no body beyond the error.
7. IF the caller's `X-Cread-Core` commit is not in the allowed list, THEN THE Cread_API SHALL answer `426` so that the Cread_App can ask the reader to update.

### Requirement 5: Error model

**User Story:** As the app, I want the backend's errors to be the same five codes the screens already handle, so that every error state keeps working.

#### Acceptance Criteria

1. THE Cread_API SHALL reject every expected failure with one of the codes `unavailable`, `not_found`, `conflict`, `limit_reached` or `invalid_input`, with the HTTP status `503`, `404`, `409`, `429` or `400` respectively.
2. THE Cread_API SHALL map an unexpected exception to `unavailable` with status `500`, SHALL log it with its stack and request id, and SHALL not expose the stack to the caller.
3. WHEN the Rate_Limiter refuses a call, THE Cread_API SHALL answer `limit_reached` with a `Retry-After` header.
4. THE Cread_API SHALL use, for each rule the `cread-ui-port` requirements tie to an error (for example the Exchange_Rules' request limit, a taken reader name, a Freeze with no Open_Missed_Day), the same code the Reference_Implementation uses.

### Requirement 6: Authentication and sessions

**User Story:** As a reader, I want to create an account and sign in with email or Google and stay signed in, so that my shelf, streak and notes are mine on any phone.

#### Acceptance Criteria

1. THE Auth_Service SHALL create accounts with an email and a password of at least 8 characters (UI Requirement 21), SHALL store passwords only as salted hashes, and SHALL reject an email already in use with `conflict`.
2. THE Auth_Service SHALL sign readers in with email and password and with Google, and SHALL return the `Session` of the Shared_Core together with a Session_Token. IF `auth.signInWithProvider` is called with `apple` before the iOS release, THEN THE Cread_API SHALL reject it with `invalid_input`.
3. WHEN a reader asks for a sign-in link or a password reset, THE Auth_Service SHALL email a single-use link that expires after 15 minutes, and SHALL answer the same way whether or not the email has an account.
4. WHEN a reader changes their email on the Account_Screen, THE Auth_Service SHALL keep the old email until the new one is confirmed through an emailed link, and `auth.accountEmail` SHALL report the unconfirmed email meanwhile.
5. THE Auth_Service SHALL keep a session valid for 60 days, renew it on use, and revoke it on log-out, on a password change (other sessions only) and on account deletion.
6. THE Rate_Limiter SHALL allow at most 5 failed sign-ins per email and 20 per address in 15 minutes.
7. THE Cread_API SHALL record a reader's `onboardingDone` and Reader_Time_Zone with the profile, so that a second phone signs in to the same state.

### Requirement 7: Account data export and deletion

**User Story:** As a reader, I want to download my data and to delete my account, so that I stay in control of what Cread keeps.

#### Acceptance Criteria

1. WHEN a reader requests an export, THE Worker SHALL build an Export_Bundle (account, card, shelves, reading states and page log, streak, notes, saved words, clubs, races, Paper_Shelf, Swaps and chats the reader took part in) as JSON in the private bucket, and SHALL email the reader a link valid for 7 days.
2. THE `auth.deletionSummary` method SHALL return the counts the Delete_Sheet shows (UI Requirement 65) from the Database.
3. WHEN a reader deletes their account, THE Cread_API SHALL revoke every session at once, and THE Worker SHALL, within 30 days, delete the reader's rows and Uploads, remove them from clubs, races and leagues, call off their open Swap_Requests and Swaps under the Exchange_Rules, and replace their name on kept notes and chat entries with "A former reader".
4. THE Cread_API SHALL not include a deleted reader in any list, search or suggestion from the moment of the request.

### Requirement 8: Time, time zones and local days

**User Story:** As a reader, I want my day to start and end at my own midnight, so that streaks, quests and daily parts follow my clock wherever the server is.

#### Acceptance Criteria

1. THE Cread_API and THE Worker SHALL read the current time only from the Server_Clock, and tests SHALL be able to pin and move it.
2. THE Client_Adapter SHALL send the phone's IANA time zone in the `X-Time-Zone` header, and WHEN it differs from the stored Reader_Time_Zone, THE Cread_API SHALL store the new one.
3. THE Cread_API SHALL count every Local_Day rule (Lit_Days, Missed_Days, the Open_Missed_Day, today's pages, daily quests, daily parts, read-along entries) in the reader's Reader_Time_Zone, using the Shared_Core's `calendarDay` functions.
4. THE Worker SHALL close each league cohort's week on Monday at 09:00 in the cohort's time zone (UI Requirement 49).
5. IF a reader's Reader_Time_Zone changes during a Local_Day, THEN THE Cread_API SHALL keep the days already closed as they were and count from the new zone onward.

### Requirement 9: Catalogue and book metadata

**User Story:** As a reader, I want to browse, search and open the catalogue, so that every library screen shows real books.

#### Acceptance Criteria

1. THE Cread_API SHALL serve `catalogue.getBook`, `getBooks`, `getBookDetail`, `firstBookOptions`, `featured`, `drawer`, `search` and `bestMatch` from the Catalogue in the Database, with the results and orders the Reference_Implementation gives (UI Requirements 31, 33, 34).
2. THE Cread_API SHALL return every cover as a `CoverRef` of kind `url` on the CDN, and every Spine through the Shared_Core's `makeSpine`, with a `SpineImageRef` of kind `url` where the book has a spine image and its Cover_Strip where it has none.
3. THE Cread_API SHALL mark a book `bundled` when its text is published and give the URL of its current Book_Version.
4. THE `catalogue.search` method SHALL match titles and authors case- and accent-insensitively, list index cards shortest first, and answer within the latency budget of Requirement 32 for a Catalogue of 10,000 books.
5. THE Catalogue SHALL hold the featured shelves with their weekly theme line, the drawers with their books, and the first-book options, each by Content_Variant (`day`, `night`).

### Requirement 10: Book ingest

**User Story:** As an operator, I want one command that prepares and publishes a book, so that adding to the catalogue is repeatable and the app always receives correct pages.

#### Acceptance Criteria

1. THE Ingest_Tool SHALL read a Project Gutenberg source file from local disk and SHALL never fetch from Project Gutenberg.
2. THE Ingest_Tool SHALL build the book's paragraphs, headings and Canonical_Page offsets with the Shared_Core's Text_Pipeline (UI Requirements 35, 36), and SHALL refuse to publish a book whose pages fail its checks.
3. THE Ingest_Tool SHALL cut the front cover and the spine from a source image by the boxes in its book table, and SHALL work out the Cover_Strip with the rules of `cread/scripts/build-spines.py` (the plainest edge window, the ink from the cover's palette, the label rule).
4. THE Ingest_Tool SHALL publish each build as a Book_Version under content-hashed keys in the public bucket, then point the Catalogue row at it in one transaction, so that a reader never receives a mix of two builds.
5. THE Ingest_Tool SHALL be idempotent: publishing an unchanged book SHALL change nothing.
6. THE Ingest_Tool SHALL import the Cread_App's 64 catalogue books, the 10 bundled texts and the 27 photographed covers as its first run.

### Requirement 11: Book text delivery

**User Story:** As a reader, I want a book's text to arrive quickly and once, so that opening a book is fast and works offline afterwards.

#### Acceptance Criteria

1. THE CDN SHALL serve every Book_Version file with `Cache-Control: public, max-age=31536000, immutable`.
2. THE Book_Version text file SHALL use the Shared_Core's `BundledBook` shape, so that the Cread_App paginates it exactly as a bundled book.
3. THE Cread_App SHALL download a book's text the first time the reader opens it, keep it on the phone, and read it offline afterwards (Requirement 36).
4. WHEN a book has a newer Book_Version, THE Cread_App SHALL keep the reader's position by its text offset, mapped through the Shared_Core's pagination, so that re-ingest never loses a place.

### Requirement 12: Shelves and reading progress

**User Story:** As a reader, I want every page I read to count, on every phone, so that my progress, today's pages and my shelves are always right.

#### Acceptance Criteria

1. THE Cread_API SHALL serve the ShelfRepo and ReadingRepo methods with the behaviour of UI Requirements 27, 31, 37 and 45 and the Reference_Implementation.
2. WHEN `reading.recordPageTurn` reports a Canonical_Page, THE Cread_API SHALL in one transaction raise the Furthest_Page, log the new pages against today's Local_Day, update the daily goal progress, the streak, the quests, the race positions and the league XP the pages earn, and SHALL ignore a page at or below the Furthest_Page except for the position.
3. THE Cread_API SHALL treat a repeated `recordPageTurn` with the same arguments as a no-op, so that a retried request never counts pages twice.
4. THE Cread_API SHALL compute `todaySummary`, `chapterDone`, `finishedSummary` and `dailyPart` from the Database with the Reference_Implementation's rules, including the 1-day minimum of a book borrowed and finished on one day.
5. WHEN a reader joins a club, THE Cread_API SHALL put the club's book on their Reading shelf.

### Requirement 13: Streaks and freezes

**User Story:** As a reader, I want my streak to be kept by the server, so that it is the same on every phone and cannot be lost by a reinstall.

#### Acceptance Criteria

1. THE Cread_API SHALL compute the streak, Lit_Days, Missed_Days, the Open_Missed_Day, Freezes and the longest streak with the Shared_Core's Streak_Engine, by the rules of UI Requirement 28.
2. THE Cread_API SHALL sell a Freeze for 200 XP from the one XP_Balance only while fewer than 2 are in store, and SHALL spend a Freeze only on an Open_Missed_Day, with the codes the Reference_Implementation uses when it refuses.
3. THE Worker SHALL, after each reader's local midnight, close the day: mark a Missed_Day, freeze it automatically where the Streak_Engine does, and queue the Lapsed_Screen state for the next launch.
4. THE `streak.friendStreak` method SHALL return the Friend_Streak from both readers' Lit_Days and frozen days.

### Requirement 14: XP and leagues

**User Story:** As a reader, I want my weekly league to rank me fairly against the readers in it, so that the weekly race to move up is real.

#### Acceptance Criteria

1. THE Cread_API SHALL award league XP for pages that count and for passed Checkpoints (30 XP each) as the Reference_Implementation does, and SHALL keep one XP_Balance per reader for Freezes.
2. THE Cread_API SHALL place each reader in a league cohort of up to 30 readers on the ladder Paper, Cloth, Leather, Gilt, formed from readers in the same time zone where possible.
3. WHEN a cohort's week closes, THE Worker SHALL move the top 10 up a league only if they earned XP that week, move ranks 26 and below down, start XP again from 0, record the reader's last week, and add the "The week is over" Inbox_Item, all in one transaction per cohort.
4. THE `league.getLeague` and `league.getStanding` methods SHALL rank readers by XP with the Reference_Implementation's tie rule, and `league.dismissWeekResult` SHALL clear the last week's card.
5. WHEN cohorts are re-formed at a week's close, THE Worker SHALL balance them to 30 readers where possible and SHALL never put a reader in two cohorts.

### Requirement 15: Races and checkpoints

**User Story:** As a reader, I want races and checkpoints to work between real readers, so that racing a friend through a book is fair and nobody can skip ahead.

#### Acceptance Criteria

1. THE Cread_API SHALL serve the RaceRepo and CheckpointRepo methods with the rules of UI Requirements 41, 43, 44, 47, 48 and 49 and the Reference_Implementation: placing automatic Checkpoints, generating and verifying questions with the Shared_Core's `checkpoints` engine, gating Race_Position with `raceGating`, and ranking finished races.
2. THE Cread_API SHALL never send the right answer of a Checkpoint to a reader who has not passed it.
3. WHEN a reader answers a Checkpoint, THE Cread_API SHALL record the outcome once, count the pages past it, award its XP on a first right answer, and send an Invalidation_Event to the race's other readers.
4. WHEN a race is created, THE Cread_API SHALL send its invitations as Inbox_Items and push notifications, and SHALL start the race when the first invited reader joins.
5. THE Worker SHALL close a race at its end date and record each reader's result and seal (UI Requirement 49).
6. THE Cread_API SHALL skip friend-set Checkpoints for a reader whose privacy setting "Friends can set checkpoints for me" is off.

### Requirement 16: Quests and the weekly hunt

**User Story:** As a reader, I want my daily quests, the together quest and the weekly hunt to track my real reading, so that the quest board rewards what I actually do.

#### Acceptance Criteria

1. THE Cread_API SHALL serve `quest.getBoard` and `quest.markHuntLineFound` with the rules of UI Requirement 29 and the Reference_Implementation, computing progress from the page log and Checkpoint outcomes of the reader's Local_Day, week and month.
2. THE together quest SHALL count both partners' pages on the same Local_Day of the User.
3. THE Worker SHALL choose each week's hunt and its Hunt_Lines before the week starts, so that every reader sees the same hunt.

### Requirement 17: Margin notes and kudos

**User Story:** As a reader, I want margin notes to appear to the right people only once I reach them, so that notes never spoil a page I have not read.

#### Acceptance Criteria

1. THE Cread_API SHALL serve `note.forBook`, `note.add` and `note.setKudos` with the visibility rule of UI Requirement 51 (`noteVisibility` in the Shared_Core): a note shows to a reader only up to their page and only to the audience its author chose.
2. THE Cread_API SHALL leave out notes by readers the User has blocked or who blocked the User.
3. THE Cread_API SHALL keep kudos idempotent per reader and note.
4. WHEN a note is added in a club's book, THE Cread_API SHALL send an Invalidation_Event to the club's members, and a push notification to members who turned on new-note notifications for that club.

### Requirement 18: Words and dictionary

**User Story:** As a reader, I want looked-up words to have real definitions and my saved words to come back on schedule, so that the word review works with any book.

#### Acceptance Criteria

1. THE Cread_API SHALL serve `word.lookup` and `word.dictionary` from a licensed dictionary dataset loaded into the Database (Open question 2), and SHALL answer `not_found` for a word it does not hold.
2. THE Cread_API SHALL schedule saved words with the Shared_Core's Word_Scheduler (UI Requirement 46).
3. THE Cread_API SHALL keep each reader's saved words with the book and page they were saved from.

### Requirement 19: Clubs and read-alongs

**User Story:** As a reader, I want clubs and read-alongs shared with real members, so that reading together is live.

#### Acceptance Criteria

1. THE Cread_API SHALL serve the ClubRepo methods with the rules of UI Requirements 50, 52, 53 and 54 and the Reference_Implementation, including members' chapters and status lines, open clubs to join, a club's meeting places, and members-only notes.
2. WHEN a reader joins or leaves a club, THE Cread_API SHALL join or leave the club's read-along with it.
3. THE Cread_API SHALL place each read-along entry in the book's text by its dated heading and unlock it on its date in the reader's Local_Day.
4. THE Worker SHALL send the read-along's "Today's entry" push notification to joined readers on each entry's date.

### Requirement 20: Friends, feed and nudges

**User Story:** As a reader, I want to find friends, see what they read and cheer them on, so that the social side of Cread is real.

#### Acceptance Criteria

1. THE Cread_API SHALL serve the FriendRepo and FeedRepo methods with the rules of UI Requirements 27, 39, 53, 55 and 61 and the Reference_Implementation.
2. THE Cread_API SHALL create Feed_Items from real events (pages read, streak milestones, Checkpoints, books finished) and show a reader only their friends' and club mates' items.
3. WHEN a reader is blocked, THE Cread_API SHALL remove them from the blocker's friends, feed, notes, suggestions and search, call off any Swap between them under the Exchange_Rules (UI Requirement 55), and hide the blocker from them in the same ways.
4. THE Cread_API SHALL limit nudges to one per sender, receiver and Local_Day, and SHALL deliver a nudge as an Inbox_Item and a push notification.
5. THE `friend.createInviteLink` method SHALL return a `cread://invite/{code}` link with a new random code that adds the inviter as a friend when opened by a signed-in reader.
6. THE `friend.searchReaders` method SHALL match reader names case-insensitively and leave out the User, blocked readers and deleted accounts.

### Requirement 21: Exchange of paper books

**User Story:** As a reader, I want to swap paper books with friends and club mates under clear rules, so that swaps are fair and nobody is left waiting.

#### Acceptance Criteria

1. THE Cread_API SHALL serve the ExchangeRepo and SwapRepo methods with the rules of UI Requirements 56 to 59 and the Shared_Core's `exchangeRules`.
2. THE Cread_API SHALL show a Paper_Shelf only to its owner's friends and club mates.
3. THE Cread_API SHALL allow at most 3 open Swap_Requests per reader and one per owner, and SHALL refuse more with `limit_reached`.
4. THE Worker SHALL lapse a Swap_Request and a Swap 7 days after they were made or agreed, with the Inbox_Items the Reference_Implementation creates.
5. WHEN both handovers of a Swap are recorded, THE Cread_API SHALL move each book to its new owner's Paper_Shelf in one transaction.

### Requirement 22: Swap chat and meet-ups

**User Story:** As a reader in a swap, I want to chat with the other reader and agree a time and place, so that the handover happens.

#### Acceptance Criteria

1. THE Cread_API SHALL serve the ChatRepo methods with the rules of UI Requirement 60, carrying real messages between the two members of an agreed Swap and nobody else.
2. THE Cread_API SHALL offer meet-up days and places with the rules the Reference_Implementation uses (`chat.meetPlaces`).
3. WHEN a message, a proposal or an answer is sent, THE Cread_API SHALL send an Invalidation_Event to both members and a push notification to the other member.
4. THE Cread_API SHALL close a Swap's chat when the Swap is done, lapses or is called off, and keep it readable to its members for 7 days after.
5. THE Cread_API SHALL limit a chat message to 1,000 characters and a member to 30 messages a minute.

### Requirement 23: Places

**User Story:** As a reader, I want to find public places to meet and keep my favourites, so that meet-ups are easy to agree.

#### Acceptance Criteria

1. THE Cread_API SHALL serve `place.search` from a place-search provider (Open question 3) restricted to public places, and SHALL cache answers per query for 24 hours.
2. THE Cread_API SHALL keep each reader's saved places, and serve `place.clubPlaces` from the meeting places of the reader's clubs (UI Requirement 64).

### Requirement 24: Wax seals

**User Story:** As a reader, I want seals pressed for what I really did, so that the seal collection means something.

#### Acceptance Criteria

1. THE Cread_API SHALL compute every seal's progress and pressed date from the reader's data with the 24 seals and rules of UI Requirement 62 and the Reference_Implementation.
2. WHEN a seal is pressed, THE Cread_API SHALL record the date once and add the Inbox_Item and Feed_Item the Reference_Implementation creates.

### Requirement 25: Inbox

**User Story:** As a reader, I want one inbox of everything that needs me, so that nothing is missed.

#### Acceptance Criteria

1. THE Cread_API SHALL create Inbox_Items from real events with the kinds, wording parts and actions of UI Requirement 30 and the Reference_Implementation.
2. THE `inbox.list`, `inbox.unreadCount` and `inbox.markRead` methods SHALL work from the Database and keep at most the newest 200 items per reader.
3. WHEN an Inbox_Item is created, THE Cread_API SHALL send an Invalidation_Event for `inbox` to its reader.

### Requirement 26: Settings and privacy

**User Story:** As a reader, I want my privacy and notification choices kept by the server and respected, so that they hold on every phone.

#### Acceptance Criteria

1. THE Cread_API SHALL serve `settings.get`, `setPrivacy` and `setNotification` with the settings of UI Requirement 63.
2. THE Cread_API SHALL enforce each privacy setting wherever it applies (who sees the Paper_Shelf, who can set Checkpoints, who sees reading activity), and THE Worker SHALL send a push notification only when the matching notification setting is on.

### Requirement 27: Uploads

**User Story:** As a reader, I want to add a face photo and photos of my own books, so that my card and my paper shelf look like mine.

#### Acceptance Criteria

1. THE Cread_API SHALL issue a pre-signed upload URL for the private bucket, valid for 10 minutes, for an image of type JPEG, PNG or WebP of at most 5 MB, and the phone SHALL upload directly to the Object_Store.
2. WHEN the phone confirms an upload, THE Cread_API SHALL check its type and size, record it against the reader, and return its reference.
3. THE Cread_API SHALL serve an Upload through a signed CDN URL valid for 7 days, and only to readers allowed to see the object it belongs to (the card to everyone who can see the reader; a paper-book photo to those who can see the Paper_Shelf).
4. THE Worker SHALL delete an Upload no longer referenced after 24 hours.

### Requirement 28: Live updates

**User Story:** As a reader, I want chat messages, race moves and inbox items to appear without pulling to refresh, so that the app feels live.

#### Acceptance Criteria

1. THE Cread_API SHALL serve an authenticated Live_Channel at `/live` over WebSocket, and over server-sent events where the Host does not support WebSocket (Open question 1).
2. THE Cread_API SHALL send on the Live_Channel only Invalidation_Events naming Query_Layer areas, never data, so that the Cread_App refetches through the RPC_Routes with its usual rules.
3. THE Cread_API SHALL fan Invalidation_Events out through Redis, so that a reader connected to any instance receives them.
4. THE Live_Channel SHALL send a heartbeat every 25 seconds, and THE Cread_App SHALL reconnect with backoff and refetch its active queries after reconnecting.

### Requirement 29: Push notifications

**User Story:** As a reader, I want notifications for the things that need me, so that I come back when a friend waits on me.

#### Acceptance Criteria

1. THE Cread_API SHALL register and remove Push_Tokens per reader and phone.
2. THE Worker SHALL send push notifications through the Push_Service for nudges, race invitations and moves, Checkpoints set for the reader, swap requests, answers, chat messages and meet-ups, read-along entries and the daily-parts morning notification, each only when its notification setting is on.
3. THE Worker SHALL send in batches, read the Push_Service receipts, and remove Push_Tokens the receipts report as no longer registered.
4. THE daily reminder SHALL stay a local notification scheduled on the phone (UI Requirement 24), and the Worker SHALL not send it.

### Requirement 30: Background and scheduled jobs

**User Story:** As an operator, I want every timed rule run by the worker reliably, so that weeks close, swaps lapse and days end even when nobody opens the app.

#### Acceptance Criteria

1. THE Worker SHALL run the scheduled jobs: day close per Reader_Time_Zone (every 15 minutes, for the zones whose midnight passed), league week close per cohort, race close, Swap_Request and Swap lapse, read-along entry notices, daily-parts notices, weekly hunt selection, Upload clean-up, account deletion, export building, push receipts and the nightly Backup.
2. THE Worker SHALL make every job idempotent, so that running it twice for the same moment changes nothing the second time.
3. THE Worker SHALL retry a failed job up to 5 times with exponential backoff, and keep a failed job in the queue for inspection after the last attempt.
4. THE Cread_API SHALL also apply a due rule when a reader's call needs it before the Worker has run (for example a lapsed Swap_Request read in `exchange.outgoing`), using the same function the Worker uses.

### Requirement 31: Moderation and safety

**User Story:** As a reader, I want abuse to be reportable and limited, so that Cread stays a kind place.

#### Acceptance Criteria

1. WHEN a reader reports another reader, a note or a chat entry, THE Cread_API SHALL add it to the Moderation_Queue with the reporter, the subject and the content at that moment.
2. THE Cread_API SHALL limit, per reader, notes to 30 an hour, friend requests to 50 a day, swap asks to the Exchange_Rules, and nudges to Requirement 20.
3. THE Cread_API SHALL refuse text fields longer than their limits (reader name per UI Requirement 22, note 500 characters, chat 1,000 characters, club name 40 characters) with `invalid_input`.

### Requirement 32: Performance and scalability

**User Story:** As the product owner, I want the backend to stay fast as readers grow, so that the app keeps feeling instant.

#### Acceptance Criteria

1. THE Cread_API SHALL answer 95 % of RPC calls within 150 ms and 99 % within 400 ms, measured at the server, at 200 requests per second on the Pro plan of the Host.
2. THE Cread_API SHALL keep no reader state in process memory between requests, so that more instances can be added behind the Host's load balancer.
3. THE Database SHALL have an index for every query an RPC_Route or a job runs, and THE test suite SHALL fail on a sequential scan of a table holding more than 1,000 rows in the query-plan check.
4. THE Cread_API SHALL reach the Database through a connection pool sized from the environment, and SHALL return lists that can grow (feed, inbox, notes, search) in pages.
5. THE CDN, not the Cread_API, SHALL serve book texts, covers, spines and Uploads.

### Requirement 33: Observability and operations

**User Story:** As an operator, I want to see what the service is doing and recover from failures, so that problems are found before readers report them.

#### Acceptance Criteria

1. THE Cread_API and THE Worker SHALL write structured JSON logs with level, time, request id or job id, reader id (never email), route or job, duration and outcome.
2. THE Cread_API SHALL serve the Health_Endpoints, `/readyz` answering `503` when the Database or Redis is unreachable.
3. THE Cread_API SHALL report unexpected errors to an error-tracking service when one is configured.
4. THE Worker SHALL write a Backup every night, keep 14 daily and 8 weekly Backups in the Object_Store, and THE runbook SHALL describe a restore that is tested before launch.
5. THE Cread_API SHALL apply pending Migrations at start-up under a database lock, so that only one instance migrates and the others wait.

### Requirement 34: Deployment

**User Story:** As an operator, I want one image deployed as two services on any Host, so that moving Host is a configuration change.

#### Acceptance Criteria

1. THE deployment SHALL run the Cread_API and the Worker from the same image with `ROLE=api` and `ROLE=worker`, with the Database and Redis add-ons of the Host and the Object_Store on Cloudflare.
2. THE deployment SHALL use only a container image, environment variables, a public HTTPS port, Health_Endpoints and outbound connections, so that it runs unchanged on the fallback Hosts.
3. THE repository SHALL describe in `docs/deploy.md` the setup on EthioDeploy and on one fallback Host, the environment variables, the domains, and the steps to move between Hosts.
4. THE Staging deployment SHALL run the same image with its own Database, Redis and buckets.

### Requirement 35: Repository contract parity

**User Story:** As a developer, I want the same contract tests to pass against the mock and the real service, so that the app behaves the same on either.

#### Acceptance Criteria

1. THE Contract_Suite SHALL hold cases for all 22 repositories in the Cread_App's `REPO_CONTRACT_CASES`, written from the `cread-ui-port` requirements and the Reference_Implementation, each case starting from the Demo_Seed and a pinned clock.
2. THE Contract_Suite SHALL pass against the Reference_Implementation in the Cread_App's test run, and against the Cread_API through the Client_Adapter in this repository's test run.
3. IF the Cread_API and the Reference_Implementation disagree on a case, THEN the disagreement SHALL be settled by the `cread-ui-port` requirements, and the losing side SHALL be fixed.

### Requirement 36: Client integration in the app

**User Story:** As a reader, I want the app to use the real backend without any screen changing, so that the move from the mock is invisible except that my data is now shared.

#### Acceptance Criteria

1. THE Cread_App SHALL implement the Client_Adapter, a Repository_Contract implementation built from `REPO_METHODS` that calls the RPC_Routes, rejects with the server's `RepoError` code, retries `unavailable` on reads with backoff, and maps `401` to signing the reader out to the Log_In_Screen.
2. THE Cread_App's repository registry SHALL choose the Client_Adapter or the Mock_Backend from a build-time setting, keeping the Mock_Backend for development and the Screen_Gallery.
3. THE Cread_App SHALL keep the Session_Token in `expo-secure-store`, never in the Local_Store.
4. THE Cread_App SHALL open the Live_Channel while in the foreground and turn each Invalidation_Event into TanStack Query invalidations through its existing invalidation areas.
5. THE Cread_App SHALL register a Push_Token after the reader allows notifications, and open the screen a notification names when it is tapped.
6. THE Cread_App SHALL download, cache and open non-bundled book texts as Requirement 11 states, and show covers and spines from URLs through `makeSpine` and `bookImages`.
7. THE Cread_App SHALL upload pictures through the pre-signed URLs of Requirement 27.
8. THE Cread_App SHALL show an empty state on every screen whose data can now be empty, once those states are designed (Open question 5), and SHALL not ship the Client_Adapter to production before then.
9. WHILE the Cread_App runs on Android, THE Sign_Up_Screen and THE Log_In_Screen SHALL leave out "Continue with Apple", until the iOS release adds Sign in with Apple.

### Requirement 37: Staging and demo data

**User Story:** As the product owner, I want a staging service filled with the Prototype's sample people, so that I can review the real backend with the same story as the mock.

#### Acceptance Criteria

1. THE repository SHALL provide a command that loads the Demo_Seed into a Staging Database from the Reference_Implementation's seed builders, with the sample account `corvid@mail.example`.
2. WHILE the environment is `staging`, THE Cread_API SHALL offer the pinned-clock and "Next day" controls of the Screen_Gallery (UI Requirement 84) through `POST /dev/*` routes, and WHILE the environment is `production`, THE Cread_API SHALL not register those routes.
3. WHILE the environment is `staging`, THE Worker SHALL simulate the sample readers' reading days as the Reference_Implementation's "Next day" does.

### Requirement 38: Testing

**User Story:** As a developer, I want fast tests for every rule and every route, so that changes are safe.

#### Acceptance Criteria

1. THE repository SHALL run unit, property and integration tests with Vitest and fast-check, against an in-process PostgreSQL (PGlite) and an in-memory Redis substitute, with no network access.
2. THE repository SHALL have a property test for each correctness property in the design, with at least 100 runs each.
3. THE repository SHALL run the Contract_Suite against the Cread_API through the Client_Adapter on every change.
4. THE repository SHALL run a smoke load test against Staging before each release and compare it with the budget of Requirement 32.
5. THE Pre-commit gate SHALL be `typecheck`, `lint` and `test` all passing.

### Requirement 39: Data protection and retention

**User Story:** As a reader, I want my data kept only as long as needed and protected in transit and at rest, so that I can trust Cread with it.

#### Acceptance Criteria

1. THE Cread_API SHALL be served only over HTTPS, and SHALL set `Strict-Transport-Security`.
2. THE Database and the Object_Store SHALL be encrypted at rest by the providers, and Backups SHALL be readable only with the operator's keys.
3. THE Cread_API SHALL keep logs for 30 days, Moderation_Queue entries for 1 year after they are closed, and Export_Bundles for 7 days.
4. THE Cread_API SHALL keep the page log (a reader's per-day pages) for the life of the account, since streaks, seals and the calendar read it, and SHALL delete it with the account.
