# Integration verification report

Snapshot date: 2026-12-25. No provider credentials were available during this build — the
owner fills those in after review. "Live-tested" below means a real network call actually
happened during this build (confirming a doc, an endpoint, or a behavior), not that a full
paid production ran.

## Implemented and locally tested (fixtures, no network, no cost)

- Full stage pipeline DISCOVERY → … → EXPORT/SHORTS runs end to end against fixtures with a
  real backend process (manually smoke-tested: `POST /api/episodes` → approve → reaches
  `EXPORT`/`paused_review` with the real blocker reason recorded).
- Budget ledger: reservation/commit/release, insufficient-budget refusal, unknown-usage
  blocking and resolution, owner-entered subscription-vs-quota separation, and a same-process
  concurrency check (20 sequential reservations against a known balance never overspend) —
  `backend/test/budget.test.ts`, 7 tests.
- Restart reconciliation: a `provider_requests` row left `dispatched`/`polling` is marked
  `reconciling` and surfaced, never silently retried — `backend/test/reconciliation.test.ts`.
- Script-edit invalidation: editing an approved script resets to the approval gate, deletes
  the scenes that depended on the old text, and leaves the unrelated `RESEARCH` checkpoint
  untouched — `backend/test/scriptInvalidation.test.ts` (real Fastify app + SQLite, via
  `app.inject`).
- Pronunciation substitution is whole-word only, never a blanket letter replacement, and
  leaves the caller's canonical string unmutated — `backend/test/pronunciation.test.ts`.
- Every adapter (Gemini, YouTube, ElevenLabs, Pexels) returns a clearly `fixture: true` result
  with no credentials configured, and the ElevenLabs fixture writes a real local silent WAV
  file rather than claiming a result with no file at all —
  `backend/test/fixtureMode.test.ts`.
- No secret-value strings appear in the built frontend bundle (checked by grepping
  `frontend/dist/assets/*.js` for each provider's env var name/key-shaped strings after
  `npm run build`; the one match found was a user-facing Arabic warning that names the env
  var, not its value).
- Backend binds to `127.0.0.1` by default; CORS is restricted to the local Vite dev origin.

All 17 backend tests pass (`npm run test -w backend`); both workspaces type-check clean
(`npm run typecheck`); both build clean (`npm run build`).

## Live-tested during this build

- **InVideo MCP endpoint** (`https://mcp.invideo.io/mcp`): a real, unauthenticated tool call
  was made during manual smoke-testing (triggered by the ASSETS stage before the no-token
  short-circuit was added) and returned the documented device-sign-in guidance, naming the
  same OAuth device endpoint, client ID, and `.well-known` discovery path described in the
  product brief's own research dated 2026-12-25. This confirms the MCP server and its
  advertised auth flow are real and currently reachable; it is not a completed account
  authorization.
- Current Gemini model IDs/pricing and the ElevenLabs/MCP TypeScript SDK method names and
  field shapes used by the adapters were checked against live docs/type declarations during
  this build (see `docs/architecture.md` and inline comments for sources and dates); not the
  same as a billed Gemini/ElevenLabs API call.

## Implemented but waiting on owner credentials/authorization

- **Gemini** (research/writing/vision): code path is complete (`backend/src/providers/gemini.ts`);
  needs `GEMINI_API_KEY`. Model IDs are configurable; re-verify current stable names/pricing
  before heavy use (see `docs/architecture.md`).
- **YouTube Data API**: needs `YOUTUBE_API_KEY`.
- **ElevenLabs**: needs `ELEVENLABS_API_KEY` + `ELEVENLABS_VOICE_ID` for an already-cloned
  voice on the owner's account. Voice-existence check and the with-timestamps call are
  implemented and type-verified against the installed SDK's declarations, not yet run live.
- **Pexels** (optional): needs `PEXELS_API_KEY`.
- **InVideo**: device sign-in flow is implemented (`backend/src/providers/invideoAuth.ts`,
  `invideo.ts`, Connections & Settings page) but has never been completed by an account owner.
  Once authorized, `search_library`/`add_media`/export are called only after confirming they
  exist in that account's live `tools/list` response.
- Paid smoke tests (`npm run test:live -w backend`, opt-in, `PAID_SMOKE_TEST_MAX_USD` default
  $1) have not been run — no credentials were available.

## Unsupported or blocked, with evidence

- **End-to-end export of a playable MP4** is blocked today, specifically: the ASSETS/EXPORT
  stages detect "no stored InVideo device-auth token" before attempting any network call and
  stop with `status: paused_review`, `reason: no_export_tool` (or an explicit "InVideo not
  authorized" scene flag), rather than claiming success. Finished stages (script, approved
  narration audio with timing, scene plan) are preserved and visible in Review & Exports as
  partial, explicitly-labeled local files — not substituted for a finished video.
- Discovery-stage composite scoring beyond raw YouTube signals is not built (see
  `docs/architecture.md`, "Known gaps").
