# Implementation Plan: from finished builds to the Play Store

Everything that stands between the work done (two specs, `cread-ui-port` in the app and
`cread-backend` here) and Cread live on Android. It takes in the tasks still open in both specs, the
follow-ups and questions in `docs/decisions.md`, and the gaps a review of both repositories found on
29 Nov 2026 (marked **[gap]**).

Owners: **[you]** needs your accounts, money, content or judgement; **[me]** is code and docs I do;
**[both]** is me preparing and you deciding or clicking. Tasks marked `*` can wait until after launch.

## Where things stand (review, 29 Nov 2026)

| Area | State | Evidence | What is not yet proven |
| --- | --- | --- | --- |
| App (`cread-ui-port`) | All required tasks done; 40 optional property tests open | 104 suites, 2,465 tests pass | Nothing has run against the real backend on a phone |
| Backend (`cread-backend`) | Tasks 1 to 17 done; 10.6, 18.4 and 19 open | 55 files, 548 tests, contract suite of all 22 repositories, query-plan check | Never deployed; load and restore only rehearsed locally |
| App integration (task 16) | Done in code: registry switch, Live_Channel, book texts, push, uploads, deep links, empty states | Unit and screen tests with fakes | Google sign-in, push and uploads need native setup and a device |
| Infrastructure | Render Blueprint (free plan + Neon) and the setup doc written | `render.yaml`, `docs/deploy.md`, the "Cread setup" doc | No accounts, buckets, domain or deploy yet |
| Source control | App on GitHub (`Issmuth/cread`), integration work on `feat/backend-integration`, 26 commits ahead of `main` | `git log` | **[gap]** The backend has no remote; neither repository has CI |

Gaps the review found in code that is otherwise finished:

- **[gap]** Google sign-in: the app has no native Google library and passes no `providerToken`, so "Continue with Google" fails against the real backend.
- **[gap]** Push: `app.json` sets `enableRemoteNotifications: false` and has no `googleServicesFile`, so a build cannot receive remote pushes.
- **[gap]** Upgrades: the Client_Adapter's `onUpgradeRequired` is not wired, so an app the API no longer accepts (`426`) shows a generic error instead of "Update Cread".
- **[gap]** Invite links are `cread://invite/{code}`: many chat apps do not make a custom scheme tappable, and a friend without the app gets nothing.
- **[gap]** Moderation: reports go into the Moderation_Queue, but nothing lets anyone read or act on them.
- **[gap]** Play needs a privacy policy URL and a web page to delete an account; neither exists.
- **[gap]** Builds: there is no `eas.json`, so no build profile sets `EXPO_PUBLIC_BACKEND`, `EXPO_PUBLIC_API_URL` or `EXPO_PUBLIC_CORE_COMMIT`.
- **[gap]** Credits: Wiktionary (CC BY-SA), OpenStreetMap (ODbL), Project Gutenberg and the fonts and icons need an attributions screen.
- **[gap]** `npm audit`: 4 moderate findings in the backend's production dependencies, 20 in the app's.

## Tasks

- [ ] 1. Source control and CI
  - [ ] 1.1 Put the backend on GitHub **[you]**
    - Create `Issmuth/cread-backend` (private is fine) in the same account as the app, so the submodule's relative URL `../cread` resolves; I push `main` once it exists
  - [ ] 1.2 Merge the app's integration branch **[both]**
    - I open a pull request from `feat/backend-integration` to `main` with a summary; you review and merge; the backend's pin then points at a commit on `main`
  - [ ] 1.3 Add CI to both repositories **[me]**
    - GitHub Actions on every push and pull request: typecheck, lint and tests (the backend's whole gate, the app's Jest suite)
    - A workflow that builds the backend image with the submodule and pushes it to GitHub Container Registry, the fallback if Render cannot fetch `vendor/cread`
  - [ ] 1.4 Commit the EAS project link **[me, with your OK]**
    - The `app.json` changes your `eas init` made (`extra.eas.projectId`, `owner: cread-app`) are uncommitted

- [ ] 2. Accounts, domain and services
  - [ ] 2.1 Choose and buy the domain **[you]**
    - Needed for `api.` and `cdn.` (and their `staging.` twins), the email sending domain and the policy pages
  - [ ] 2.2 Cloudflare **[you]**, steps in `docs/deploy.md`
    - Add the domain's DNS to Cloudflare; create R2 buckets `cread-staging-books` (public), `cread-staging-uploads` (private), later the production three and `cread-backups`
    - Connect `cread-staging-books` to `cdn.staging.<domain>`; make an R2 API token for the buckets
  - [ ] 2.3 Uploads edge Worker **[both]**
    - I fill `tools/cdn/wrangler.toml` with your names; you run `npx wrangler deploy --env staging` and set `CDN_SIGNING_KEY` from Render
  - [ ] 2.4 Resend **[you]**
    - Verify the sending domain (SPF, DKIM); create an API key; the free tier is 100 emails a day, which caps sign-ups and links on Staging
  - [ ] 2.5 Neon and Render **[you]**, steps in the setup doc
    - Neon project in Frankfurt; Render workspace connected to GitHub with access to both repositories
  - [ ] 2.6 Expo and Firebase **[you]**, steps in the setup doc
    - EAS project (done: `c51f3e92-…`); Firebase project with the Android app `com.issmuth.cread`; `google-services.json` to me; the FCM V1 key uploaded to Expo
  - [ ] 2.7 Google sign-in credentials **[you]**, steps in the setup doc
    - Consent screen in production; the Web client (ID to me, secret into Render); Android clients for the Play App Signing SHA-1 and the EAS upload SHA-1 I send you
  - [ ] 2.8 Geoapify key **[you]**
    - A free account and an API key, into Render as `GEOAPIFY_API_KEY`
  - [ ] 2.9* Error tracking **[you]**
    - A Sentry (or GlitchTip) project's DSN into Render as `ERROR_TRACKING_DSN`

- [ ] 3. Features still to build
  - [ ] 3.1 Dictionary from Wiktionary (backend 10.6) **[me]**
    - An ingest step that reads kaikki.org's English extract, keeps each word's part of speech and first senses, maps inflected forms to their base word, and fills the `dictionary` table; the WordRepo looks up a tapped word through its base form
    - Tests for lookups of inflected and archaic words; the query-plan check over the new lookups
  - [ ] 3.2 Place search on Geoapify (backend 10.6) **[me]**
    - A `PlaceSearch` adapter for Geoapify's Places API (cafés, libraries, bookshops, museums), behind the existing 24-hour cache; "OpenStreetMap" credited where results show
    - "Add a place by hand" (a name and a street): a contract method in both repositories, a sheet on the meet-up and Places screens
    - Ten Addis Ababa searches shown to you before it is switched on **[both]**
  - [ ] 3.3 Decide the hunt-clue rules **[you]**
    - Who may hide clues (everyone, or after some weeks of reading); the reward (XP, a seal, both); curated lines for thin weeks or not
  - [ ] 3.4 Reader-written hunt clues **[me]**, after 3.3 (decision I78)
    - Contract: `quest.hideClue(bookId, start, end, clue, missHint)`, `quest.markClueGood(lineId)`, the clue's finders count; backend tables for the pool, the good marks and the weekly pick; the `weekly-hunt` job choosing five lines from the pool (most-read books, one per writer, favouring good clues)
    - App: "Hide a clue" in the reader's selection menu, the one-field sheet with the quote check and the drafted miss hint, the envelope moment, the occasional after-chapter prompt, "Good clue" after a find, and the writer's inbox note
    - Reports of a clue go to the Moderation_Queue; property tests that a clue never quotes its line and the weekly pick is fair
  - [ ] 3.5 Native Google sign-in **[me]**, after 2.7 **[gap]**
    - `@react-native-google-signin/google-signin` and its config plugin; the registry passes the ID token as `providerToken`; a device test of sign-up and log-in
  - [ ] 3.6 Turn remote push on **[me]**, after 2.6 **[gap]**
    - `enableRemoteNotifications: true`, `android.googleServicesFile`, the Android notification channel for pushes; a device test that a nudge arrives and its tap opens the inbox
  - [ ] 3.7 "Update Cread" prompt **[me]** **[gap]**
    - Wire `onUpgradeRequired` to a sheet that opens the Play listing; `ALLOWED_CORE_COMMITS` keeps the previous build until it is gone (runbook)
  - [ ] 3.8 Invite links that work everywhere **[me]** **[gap]**
    - `https://api.<domain>/i/{code}`: opens the app when installed (Android App Link, `assetlinks.json` served by the API), else the Play listing with the code kept for after install
  - [ ] 3.9 Moderation review **[me]** **[gap]**
    - An operator command (`npm run moderation`) to list open reports with their snapshot, and to close one with an action (dismiss, remove a note or clue, suspend a reader); the 1-year retention of closed entries in the clean-up
  - [ ] 3.10 Attributions **[me]** **[gap]**
    - An "About and credits" row in Settings: Project Gutenberg, Wiktionary (CC BY-SA), OpenStreetMap (ODbL), the fonts' and Phosphor's licences; the app's version and Shared_Core commit
  - [ ] 3.11 Build profiles **[me]** **[gap]**
    - `eas.json` with `development`, `preview` (Staging, `EXPO_PUBLIC_BACKEND=http`) and `production` profiles, `EXPO_PUBLIC_CORE_COMMIT` from the build's commit, `versionCode` auto-increment

- [ ] 4. Staging live
  - [ ] 4.1 Deploy from the Blueprint **[you]**, after 1.1, 2.2 to 2.5
    - Fill the values Render asks for; check `/version` and `/readyz`; tell me if the image build fails on the submodule (then 1.3's registry image)
  - [ ] 4.2 Import the catalogue and seed **[both]**
    - `npm run ingest -- --all` with the book sources and the 27 cover photographs; `npm run seed:demo -- --reset --load-readers=50`; pin the clock
  - [ ] 4.3 Set `ALLOWED_CORE_COMMITS` and the Google values **[both]**

- [ ] 5. The app against Staging, on a phone
  - [ ] 5.1 Build a preview APK **[both]**, after 3.11
    - `eas build --profile preview -p android`; install it on your phone
  - [ ] 5.2 End-to-end check, feature by feature **[both]**
    - Sign up, log in, emailed sign-in link, log out, password reset; Google sign-in (after 3.5)
    - Onboarding to the first book; reading, page turns, positions across phones; a downloaded book read offline
    - Streak, quests, league, races and Checkpoints with the corvid demo; `POST /dev/next-day`
    - Friends, invite link, feed, nudges; clubs and read-alongs; notes
    - Exchange: paper book with a photo upload, a swap, the chat and a meet-up place
    - Push for a nudge (after 3.6); live updates between two phones
    - Export email, account deletion; every empty state on a fresh account
    - I write the checklist as a doc with a column for what you saw; every failure becomes a task
  - [ ] 5.3 Performance on the device **[you]**
    - A release build on your phone, both themes: the frame rules of the earlier perf pass still hold with real data

- [ ] 6. Hardening
  - [ ] 6.1 Dependency audit **[me]**
    - Clear or document the `npm audit` findings in both repositories without breaking upgrades
  - [ ] 6.2 Security review **[me]**
    - Auth flows, rate limits, the dev routes' absence in production, signed URLs, logs free of emails and tokens, secrets only in Render
  - [ ] 6.3 Smoke load test on Staging (backend 18.4) **[both]**
    - On the free instance it shows only that the tool runs; the run that counts is on the paid instance before production (7.2)
  - [ ] 6.4 Restore rehearsal on Neon (backend 19) **[both]**
    - A Backup restored into a fresh database and checked, as `docs/runbook.md` says; a row in the rehearsal table
  - [ ] 6.5* The optional property tests of both specs **[me]**
    - The 40 `*` tasks of `cread-ui-port`, as time allows

- [ ] 7. Legal and the Play Store
  - [ ] 7.1 Privacy policy and terms **[both]** **[gap]**
    - I draft both from what the backend actually stores and shares; you review them (a lawyer if you can); served at `https://<domain>/privacy` and `/terms`
  - [ ] 7.2 Account deletion page **[me]** **[gap]**
    - `https://<domain>/delete-account`: how to delete in the app, and a signed-in web form that asks for the same deletion, as Play requires
  - [ ] 7.3 Project Gutenberg terms **[both]**
    - Confirm the shipped texts carry no Project Gutenberg trademark or licence text and that the app's wording follows their rules for stripped texts
  - [ ] 7.4 Store listing **[you]**, with my drafts
    - App name, short and full description, screenshots (from the Screen_Gallery), feature graphic, icon, category, contact email
    - Content rating questionnaire, Data safety form (I fill a draft from what the backend collects), target audience, ads (none)
  - [ ] 7.5 Testing track **[you]**
    - Internal testing first; if your developer account is a personal one made after November 2023, Play requires a closed test with at least 12 testers for 14 days before production, so start it early

- [ ] 8. Production and launch
  - [ ] 8.1 Decide the launch plan **[you]**
    - The smallest paid setup (about $30 a month) or always-on alone ($7) to start; production needs backups (`R2_BACKUPS_BUCKET`, `BACKUP_PUBLIC_KEY`) by configuration
  - [ ] 8.2 The operator's backup key pair **[you]**
    - Made and stored offline as `docs/runbook.md` says; the public key into Render
  - [ ] 8.3 Production environment **[both]**
    - A production `render.yaml` (or Blueprint copy) with the production buckets, domain and secrets; ingest the catalogue; no Demo_Seed
  - [ ] 8.4 Load test against production before opening it **[both]**
    - 200 requests a second within the budget, or a second API instance
  - [ ] 8.5 Production build and release **[both]**
    - `eas build --profile production`; `ALLOWED_CORE_COMMITS` set to its commit; staged rollout on Play
  - [ ] 8.6 Final checkpoint **[both]**
    - Both suites green, both runbook rehearsals done on the Host, the policy pages live, the store listing approved

- [ ] 9. After launch*
  - [ ] 9.1* Uptime and alerts: an external check on `/readyz` and the error tracker's alerts to your email
  - [ ] 9.2* Logs kept 30 days with a Render Log Stream (Requirement 39.3)
  - [ ] 9.3* Drawn empty-state scenes, drafted in the design prototype for your review, then ported
  - [ ] 9.4* Sign in with Apple and the iOS release

## Decisions waiting on you

| Decision | Needed for | Default if you have none |
| --- | --- | --- |
| The domain name | 2.1 and everything after it | none: this blocks Staging's URLs |
| The three hunt-clue rules | 3.4 | Everyone may hide clues; XP and a seal; curated lines fill thin weeks |
| The launch budget | 8.1 | Always-on API ($7) with Neon free, then the full paid setup at the first sign of load |
| Whether to commit the `eas init` changes | 1.4 | Commit them |
| Your Play developer account type (personal or organisation) | 7.5 | Plan for the 12-tester, 14-day closed test |

## Order

1. Week 1: 1.1 to 1.4, 2.1 to 2.8 (yours, in parallel), 3.1, 3.2, 3.7, 3.9 to 3.11 (mine).
2. Week 2: 4.1 to 4.3, then 3.5, 3.6, 3.8 once their accounts exist; 3.4 once 3.3 is decided.
3. Week 3: 5.1 to 5.3, fixing what 5.2 finds; 6.1, 6.2, 6.4; 7.1 to 7.3; start 7.5's test track.
4. Week 4 and on: 7.4, 8.1 to 8.6 when the test track allows production.
