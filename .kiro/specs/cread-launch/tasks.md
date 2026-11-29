# Implementation Plan: a working Cread for the hackathon, by 2 December 2026

The goal is narrow: by **2 Dec 2026** Cread runs on Android against the real backend and does what it
says, installed from an APK (no Play Store listing, no public or closed test track). Everything else
in the earlier launch plan stays here, marked `*` (optional for now), for after the hackathon.

Owners: **[you]** needs your accounts, money, content or judgement; **[me]** is code and docs I do;
**[both]** is me preparing and you deciding or clicking.

## Where things stand (review, 29 Nov 2026)

| Area | State | Not yet proven |
| --- | --- | --- |
| App (`cread-ui-port`) | All required tasks done; 104 suites, 2,465 tests pass | Nothing has run against the real backend on a phone |
| Backend (`cread-backend`) | Tasks 1 to 17 done; 55 files, 548 tests, the contract suite of all 22 repositories | Never deployed |
| App integration (task 16) | Done in code, tested with fakes | Device behaviour |
| Infrastructure | `render.yaml` (free plan + Neon), `docs/deploy.md`, the "Cread setup" doc | No accounts or deploy yet |
| Source control | App on GitHub (`Issmuth/cread`), work on `feat/backend-integration` | The backend has no remote; no CI |

## The hackathon setup

- **One environment, Staging**, on Render's free plan with Neon (decision I79), loaded with the
  Demo_Seed and its clock pinned at the Demo_Date: judges sign in as `corvid@mail.example` and see the
  full story (races, clubs, swaps, streaks); a fresh sign-up shows the real empty states.
- **No domain needed.** The API is at Render's `https://cread-staging.onrender.com`; book files and
  pictures come through the uploads edge Worker on its free `workers.dev` address (task 3.2).
- **Kept awake** for judging: a free uptime check pings `/healthz`, so no judge waits for a cold start.
- **Email** through Resend's test sender until a domain is verified: it reaches only your own address,
  so judges use the demo account or sign up with a password (no email needed for that).

## Tasks

- [ ] 1. Source control
  - [ ] 1.1 Put the backend on GitHub **[you]**
    - Create `Issmuth/cread-backend` (private is fine) in the same account as the app, so the submodule's relative URL `../cread` resolves; I push `main` once it exists
  - [x] 1.2 Push the app's integration branch **[me]**
    - Push `feat/backend-integration`, so the commit the backend pins is on GitHub for Render's build
  - [x] 1.3 Commit the EAS project link **[me]**
    - The `app.json` changes your `eas init` made (`extra.eas.projectId`, `owner: cread-app`)
  - [ ]* 1.4 Merge the integration branch into `main` through a pull request **[both]**
  - [ ]* 1.5 CI in both repositories: the gate on every push, and an image build with the submodule **[me]**
    - Becomes needed only if Render's build cannot fetch `vendor/cread` (then I do it in 4.1)

- [ ] 2. Accounts and services **[you]**, steps in the "Cread setup" doc and `docs/deploy.md`
  - [ ] 2.1 Cloudflare: two R2 buckets, `cread-staging-books` and `cread-staging-uploads`, and an R2 API token for them
  - [ ] 2.2 Resend: an account and an API key; the test sender `onboarding@resend.dev` for now
  - [ ] 2.3 Neon: a Frankfurt project on PostgreSQL 16; its direct connection string
  - [ ] 2.4 Render: a workspace connected to GitHub with access to both repositories
  - [ ] 2.5 Expo: done (`eas init`); an `eas` login on your machine for the APK build
  - [ ]* 2.6 A domain, `api.` and `cdn.` names, and Resend's domain verification
  - [ ]* 2.7 Firebase and the FCM key, for remote push
  - [ ]* 2.8 Google sign-in credentials
  - [ ]* 2.9 A Geoapify key, for real place search
  - [ ]* 2.10 An error-tracking DSN

- [ ] 3. Code still needed **[me]**
  - [x] 3.1 The dictionary from Wiktionary (backend 10.6, the dictionary half)
    - A long press on any word opens the Word_Sheet (decision I84): the WordRepo looks the word up in the `dictionary` table, and on a miss from kaikki.org's Wiktionary extract (inflected forms through their base word), keeping the answer; 2,500 hard words from the published books are imported ahead as a warm cache (decision I82)
    - Tests for inflected words, missing and unreachable words, and the long press; the lookup reads the table by its primary key, so it needs no query-plan check
  - [x] 3.2 Books and pictures from one Worker address
    - The uploads edge Worker also serves the public books bucket, so `CDN_BASE_URL` is the Worker's `workers.dev` address and no domain is needed; tests for both paths
  - [x] 3.3 Hide "Continue with Google" while it is not configured
    - The app shows Google sign-in only when its build says Google is set up, so no one meets a sign-in that cannot work
  - [x] 3.4 Build profiles
    - `eas.json` with a `preview` profile: `EXPO_PUBLIC_BACKEND=http`, `EXPO_PUBLIC_API_URL` set to Staging, `EXPO_PUBLIC_CORE_COMMIT` from the build's commit, an installable APK
  - [x] 3.5 Credits
    - An "About and credits" row in Settings: Project Gutenberg, Wiktionary (CC BY-SA), the fonts' and Phosphor's licences, the app's version; the dictionary's licence asks for this
  - [x] 3.6 "Explore the demo" on the sign-in screens
    - A button on the Welcome and Log_In screens that signs straight into the shared demo account (`corvid@mail.example`), shown only in builds whose profile sets the demo credentials; judges can still sign up with their own account
    - The server refuses deleting the demo account or changing its email or password, so one judge cannot lock the others out; `npm run seed:demo -- --reset` puts the demo story back
  - [ ]* 3.7 Place search on Geoapify, and "Add a place by hand" (backend 10.6, the places half); the Prototype's venues serve until then
  - [ ]* 3.8 Reader-written hunt clues (decision I78), after you decide its three rules; the curated hunt serves until then
  - [ ]* 3.9 Native Google sign-in
  - [ ]* 3.10 Remote push turned on (`enableRemoteNotifications`, `google-services.json`, the channel); local reminders work without it
  - [ ]* 3.11 The "Update Cread" prompt on `426`
  - [ ]* 3.12 `https` invite links that open the app or the Play listing
  - [ ]* 3.13 A moderation review command
  - [ ]* 3.14 Drawn empty-state scenes in place of the engraved icons

- [ ] 4. Staging live **[both]**
  - [ ] 4.1 Deploy from the Blueprint
    - You fill the values Render asks for; I send `ALLOWED_CORE_COMMITS`; check `/version` and `/readyz`
    - If the build fails on `vendor/cread`, I add 1.5's image build and you point Render at the image
  - [ ] 4.2 Deploy the edge Worker on `workers.dev` with both buckets and `CDN_SIGNING_KEY`, after 3.2
  - [ ] 4.3 Import the catalogue and seed
    - `npm run ingest -- --all` (the 10 texts, 64 catalogue books, 27 cover photographs) and the dictionary; `npm run seed:demo -- --reset`; pin the clock with `POST /dev/clock`
  - [ ] 4.4 Keep it awake: a free uptime check (for example UptimeRobot) on `/healthz` every 10 minutes **[you]**

- [ ] 5. The app on a phone **[both]**
  - [ ] 5.1 Build the preview APK (`eas build --profile preview -p android`) and install it
  - [ ] 5.2 Check what the app says it does, as the demo reader and as a new one
    - Sign up, log in, log out; onboarding to the first book
    - Reading: page turns, the dictionary on any word, aids, notes; positions kept across phones (the 10 texts ship in the app, so downloads matter only for books added later)
    - Streak, quests and the weekly hunt, league, races and Checkpoints; `POST /dev/next-day` moving the story on
    - Friends, the feed and nudges; clubs and the read-along; live updates between two phones
    - Exchange: a paper book with a photo, a swap, the chat and a meet-up place
    - Settings, account export and deletion; the empty states on a fresh account; both themes
    - I write it as a checklist doc with a column for what you saw; every failure becomes a fix, then a new APK
  - [ ]* 5.3 Frame-rate check of a release build on your phone

- [ ] 6. Hackathon submission **[both]**
  - [ ] 6.1 The project write-up: what Cread is, how to install the APK, the demo account, what is real and what is simulated (the pinned clock, the sample readers)
  - [ ] 6.2 A demo video walking the main story **[you]**
  - [ ] 6.3 Final checkpoint: both suites green, Staging up, the APK installed fresh and the checklist of 5.2 passing

- [ ]* 7. Hardening, after the hackathon
  - [ ]* 7.1 Clear or document the `npm audit` findings (4 in the backend, 20 in the app)
  - [ ]* 7.2 Security review of the deployed service
  - [ ]* 7.3 Smoke load test on a paid instance (backend 18.4)
  - [ ]* 7.4 Restore rehearsal on Neon (backend 19)
  - [ ]* 7.5 The 40 optional property tests of `cread-ui-port`

- [ ]* 8. Play Store and production, after the hackathon
  - [ ]* 8.1 Privacy policy, terms and the account-deletion page
  - [ ]* 8.2 Project Gutenberg's terms for the shipped texts
  - [ ]* 8.3 Store listing, content rating and the Data safety form
  - [ ]* 8.4 Testing track (a personal account made after Nov 2023 needs 12 testers for 14 days)
  - [ ]* 8.5 The launch budget, the backup key pair, the production environment and its load test
  - [ ]* 8.6 Production build, staged rollout, uptime alerts, 30-day logs
  - [ ]* 8.7 Sign in with Apple and the iOS release

## Schedule

| Day | Me | You |
| --- | --- | --- |
| Sun 29 Nov | 1.2, 1.3, 3.1, 3.2 | 1.1, 2.1 to 2.4 |
| Mon 30 Nov | 3.3 to 3.6; help with 4.1 to 4.3 | 4.1, 4.4 |
| Tue 1 Dec | 5.1, the 5.2 checklist, fixes and a new APK | 5.2 on your phone |
| Wed 2 Dec | the last fixes, 6.1, 6.3 | 6.2, the submission |

## Decisions waiting on you

| Decision | Needed for | Default |
| --- | --- | --- |
| The demo for judges | 3.6 | Settled 29 Nov: a shared demo account behind an "Explore the demo" button, sign-up open too |
