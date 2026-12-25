# Architecture notes

## Layout

```
backend/   Fastify + TypeScript, SQLite (better-sqlite3), local filesystem storage
frontend/  React + TypeScript + Vite + Tailwind, Arabic RTL
```

No Redis/queue broker/Kubernetes/cloud DB: volume is ~18 min/month of long-form output, one
paid job at a time. `src/workflow/runner.ts` is an in-process queue with a single in-flight
slot (`processing` flag) — simple and durable because SQLite checkpoints and
`provider_requests` rows survive a backend restart (see Reliability below), not because of any
distributed infrastructure.

## Data model (`backend/src/db/schema.sql`)

- `episodes` — one row per production, carries `stage`, `status`, the approved script hash,
  and budget authorization.
- `scenes` — one row per script segment: canonical text (captions) vs. speech text (TTS
  input, after pronunciation substitution) kept separate, plus timing once voice runs.
- `provider_requests` — every outbound paid/async call, with a local row written **before**
  dispatch and the remote ID recorded as soon as it's returned (see Reliability).
- `budget_ledger` — append-mostly ledger of reservations, committed costs, owner-entered
  subscription/topup/tax facts, and non-cash credit/stock quotas, kept separate from cash.
- `checkpoints` / `job_events` — stage outputs and the progress/SSE log.

## Stage pipeline (`backend/src/workflow/stages.ts`, `runner.ts`, `stageHandlers.ts`)

```
DISCOVERY -> RESEARCH -> SCRIPT -> AWAITING_SCRIPT_APPROVAL (human gate)
  -> PRONUNCIATION -> VOICE -> SHOT_PLAN -> ASSETS -> EDIT -> QC -> EXPORT -> SHORTS -> READY
```

`runner.ts` advances one episode by exactly one stage per tick and re-enqueues itself; nothing
at or after `AWAITING_SCRIPT_APPROVAL` runs until `POST /api/episodes/:id/approve`. Editing the
script via `PATCH /api/episodes/:id/script` after approval resets the episode to the approval
gate and deletes the (now stale) `scenes` rows it depended on — it does **not** touch the
`RESEARCH` checkpoint, which doesn't depend on the exact wording. See
`backend/test/scriptInvalidation.test.ts`.

## Provider adapters (`backend/src/providers/*`)

Each adapter exposes `isConfigured()`, `checkConnection()`, and its real operations. Every
operation checks configuration first and falls back to a fixture from `backend/src/fixtures/*`
when unconfigured — fixtures always set `fixture: true` on their result and are never
presented as a live result anywhere in the UI or reports.

- **Gemini** — grounded research (Google Search tool) is a separate call from schema-validated
  JSON extraction. The docs available when this was built didn't confirm `googleSearch` and
  `responseSchema` can be combined in one call, so the design never assumes it.
- **YouTube** — read-only `search.list`/`videos.list`, 6h in-memory cache, never defaults a
  missing statistic to `0`.
- **ElevenLabs** — resolves the configured voice ID against the account's actual voice list
  before narrating (refuses, doesn't substitute, if it's missing); uses the documented
  `with-timestamps` endpoint at `mp3_44100_128`; writes audio to local disk immediately.
- **InVideo** — OAuth metadata is discovered at runtime from the MCP server's own
  `.well-known` endpoints (never a hardcoded client ID); device-code flow per RFC 8628; MCP
  tool list is discovered via `tools/list`, and `search_library`/`add_media` are called by
  name only after confirming they exist. `needs_confirmation` results surface the job link and
  pause instead of guessing the operation succeeded.
- **Pexels** — downloads the actual licensed video file (not the preview thumbnail) and
  records creator/source page/license with the asset.

## Budget ledger (`backend/src/budget/ledger.ts`)

`reserveBudget()` is one `db.transaction()`: read the current remaining balance and insert the
pending reservation row in the same synchronous call. better-sqlite3 is synchronous and
single-connection, and Node is single-threaded with no `await` between the read and the write,
so concurrent calls from this one backend process cannot interleave — see
`backend/test/budget.test.ts` for a same-process concurrency check (20 sequential $1
reservations against a known remaining balance, verifying none overspends).

Unknown-cost usage (`recordUnknownUsage`) blocks all new reservations until resolved — "unknown
price" is never treated as free. Owner-entered facts (subscription cost, topup, tax reserve,
credit/stock quotas) are recorded once and never summed as if they were separate cash bills.

## Reliability

- A closed browser tab doesn't stop anything — the runner lives in the backend process.
- `reconcileOnStartup()` runs once at boot: any `provider_requests` row left `dispatched` or
  `polling` from before an ambiguous shutdown is marked `reconciling` and surfaced as a
  `needs_review` job event. It is never retried automatically.
- Pronunciation substitution (`backend/src/util/pronunciation.ts`) only ever matches a whole
  word from the owner's dictionary — never a blanket regex on a single letter — and scene
  timing is mapped by cumulative character offset over the *speech* text actually sent to
  ElevenLabs, not naively copied against the (possibly different-length) canonical text.

## Known gaps / honest limits

- Discovery scoring (view/channel/age normalization) is intentionally minimal right now: the
  Story Candidates page surfaces raw YouTube signals (views, channel, upload date) with an
  explicit "signal, not proof" disclaimer rather than a fabricated composite score.
- InVideo's assemble/timeline/caption tool names beyond `search_library`/`add_media` are
  discovered at runtime by hint-matching the live `tools/list` response (e.g. anything
  containing "export"); if InVideo's MCP server doesn't expose a matching tool, the app reports
  the exact discovered tool list rather than guessing a name.
- TypeScript tooling note: `typescript-eslint` does not yet support TypeScript 7.x (its peer
  range is `<6.1.0` as of this writing). Both workspaces use `tsc --noEmit` as the authoritative
  type check; ESLint is scoped to plain `.mjs` config files only until tooling catches up.
