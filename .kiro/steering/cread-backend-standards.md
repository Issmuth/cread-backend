---
inclusion: always
---

# Cread Backend: Contract Fidelity and Clean Server Code

The Cread backend serves the Expo app in `../cread/`. The app already defines what the server must do: 22 typed repository interfaces, their domain types, five error codes, and a Mock_Backend that implements every rule. The backend reproduces that contract exactly, over HTTP, with real data. When this document and the app's contract disagree, the contract wins. When the `cread-ui-port` requirements are silent, the Mock_Backend's behaviour wins.

## 1. Source of Truth

| Source | Defines |
| :--- | :--- |
| `vendor/cread/src/data/repositories/` | The 22 interfaces, `REPO_METHODS`, the error codes, the contract test harness |
| `vendor/cread/src/domain/` | Every request and response type |
| `vendor/cread/src/engines/` | The pure rules: streak, exchange, race gating, checkpoints, note visibility, word scheduling, calendar days, pagination, text pipeline, book art |
| `vendor/cread/src/data/mock/` | The Reference_Implementation of every rule the requirements do not state |
| `../cread/.kiro/specs/cread-ui-port/requirements.md` | The product rules, cited as "UI Requirement N" |
| `.kiro/specs/cread-backend/` | This service's requirements, design and tasks |

`vendor/cread/` is a pinned git submodule and is **read-only** from this repository. Change the app in `../cread/`, commit there, then move the pin. A hook asks for confirmation before any edit inside `vendor/`.

### Anti-drift rules

1. **No new contract.** Never add, rename or reshape a repository method or a domain type in this repository. If the contract must change, change it in the app first.
2. **No rule in a handler.** Route handlers validate, open a transaction, call a service and serialise. Job processors load, call a rule and commit. Rules live in the Shared_Core or `src/rules/`.
3. **No second implementation of an engine.** Import the Shared_Core engine; never rewrite its logic in SQL or in a server module.
4. **No `Date.now()`.** Read time from the injected Server_Clock and local days in the reader's Reader_Time_Zone.
5. **No data on the Live_Channel.** Send only Invalidation_Events naming query areas.

## 2. Engineering Standards

### 2.1 Project layout

- `src/api/`: the Hono app and middleware; `src/rpc/`: the route table, argument schemas and dispatcher.
- `src/services/`: one module per repository, `createXxxService(ctx)` returning `Repositories[K]`.
- `src/rules/`: server-only timed and cross-area rules, shared by services and jobs.
- `src/db/`: Drizzle schema per area, committed migrations, shared query helpers.
- `src/auth/`, `src/live/`, `src/jobs/`, `src/storage/`, `src/push/`, `src/config/`, `src/shared/` (the one alias into the Shared_Core).
- `tools/`: the Ingest_Tool, the Demo_Seed loader, the load test. `test/`: Vitest suites.

### 2.2 TypeScript

- `strict: true`. Never use `any`, `@ts-ignore` or non-null assertions on data from the network or the database.
- Import domain types from the Shared_Core; never redeclare them.
- Every RPC argument schema has a type test against the contract's parameters.

### 2.3 Data access

- One transaction per RPC call and per job step. Lock (`FOR UPDATE`) the rows that concurrent calls count: streak rows, race standings, swap-request counts.
- Publish Invalidation_Events and enqueue jobs only after commit.
- Every query an RPC_Route or a job runs has an index; growing lists are paged.
- Schema changes only through `drizzle-kit` Migrations committed in `src/db/migrations/`. Never edit an applied Migration.

### 2.4 Jobs

- Every job is idempotent, keyed as in the design's jobs table, and safe to run twice.
- A timed rule is one function in `src/rules/`, called by the job and by the service that needs it first.

### 2.5 Security and privacy

- Secrets come from the environment only. Never log a secret, a Session_Token, a password or an email.
- Check access in the service for every read: block lists, audiences, Paper_Shelf visibility, upload ownership.
- Validate every input length and type; reject with `invalid_input`.

### 2.6 Performance

- Budget: 95 % of RPC calls under 150 ms and 99 % under 400 ms at the server.
- Book texts, covers, spines and Uploads go through the CDN, never through the API process.
- No reader state in process memory between requests.

### 2.7 Before declaring a task done

Run `npm run typecheck`, `npm run lint` and `npm test`. Fix failures you caused. A task that adds or changes a service also passes its Contract_Suite cases.

## 3. Version Control and Post-Task Git Workflow

### 3.1 Repository hygiene

1. Always track `.kiro/` (specs, steering, hooks) in git.
2. Never commit `.env*`, keys, Backups or dumps.
3. Move the `vendor/cread` pin only in its own commit, after the Contract_Suite passes.

### 3.2 Pre-commit gate

1. `npm run typecheck` exits with code `0`.
2. `npm run lint` and `npm test` pass.
3. The task's checkbox in `.kiro/specs/cread-backend/tasks.md` is updated from `- [ ]` to `- [x]` in the same commit as the code.

### 3.3 Atomic conventional commits

Commit after each completed task or wave, with Conventional Commits tied to the spec and task number:

```text
<type>(cread-backend): <concise summary> [Task <wave.task>]

- Contract: <repository and methods served, or "none">
- Reference parity: <Contract_Suite cases passing>
- Rules ported from: vendor/cread/src/<file> (or "none")
```

App-side tasks (marked "in `../cread`") are committed in the app repository under its own steering file.
