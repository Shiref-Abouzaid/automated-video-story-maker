# كان يا مكان — Story Studio

A personal, local-first production pipeline for one Egyptian-Arabic storytelling channel:
discover an evergreen true story → research it → write an original second-person Egyptian
narration → generate it in your cloned ElevenLabs voice → source licensed visuals → assemble
in InVideo → export a landscape master and vertical Shorts for manual publishing.

You review and approve the script once ("موافق، نفّذ الفيديو") before any paid work starts;
you publish manually. There is no automatic social posting.

## Status at a glance

This is a working application, not a mock. **Every stage runs today in fixture mode** (no
credentials needed) so you can see the whole pipeline end to end. Real provider calls activate
automatically the moment you fill in each provider's key in `backend/.env` — see
`docs/verification-report.md` for exactly what is implemented-and-tested vs. live-tested vs.
waiting on your credentials vs. blocked.

The one piece that cannot be exercised without you: **InVideo** requires a one-time device
sign-in from the app (Connections & Settings → "ابدأ تفويض الحساب"). Until that's done, the
app still produces script, approved narration audio, and sourced assets — it just can't call
InVideo's assemble/export tools yet, and says so plainly in the UI instead of faking a result.

## Running it

Prerequisites: Node.js 22+ (tested on 24), npm.

```bash
npm install            # from the repo root — installs both workspaces
npm run dev            # starts backend (http://127.0.0.1:4000) and frontend (http://localhost:5173) together
```

Open http://localhost:5173. The backend binds to `127.0.0.1` only by default (see
`backend/src/config/env.ts` / `HOST` in `.env`) — it is not reachable from other machines
unless you deliberately change that and add your own access control first.

`backend/.env` is created automatically from `.env.example` on first setup (blank secrets).
Fill in whichever providers you want to activate; each one works independently — see
"Providers" below.

Other commands:

```bash
npm run build          # type-checks and builds both workspaces
npm run test           # backend unit/integration tests (fixtures only, no network, no cost)
npm run test:live -w backend   # OPT-IN: real provider calls, see "Live tests" below
npm run typecheck
```

## Providers you'll need to fill in

Edit `backend/.env` (never commit real values — it's gitignored). Each row in Connections &
Settings shows missing / configured-but-untested / connected / unauthorized / quota-limited /
unsupported, with the last checked time and a sanitized error.

| Provider | What for | Where to get a key |
|---|---|---|
| Gemini (`GEMINI_API_KEY`) | research, writing, vision inspection | https://aistudio.google.com/apikey |
| YouTube Data API (`YOUTUBE_API_KEY`) | read-only discovery signals | Google Cloud Console → enable "YouTube Data API v3" |
| ElevenLabs (`ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID`) | your cloned narration voice | https://elevenlabs.io/app/settings/api-keys — voice ID must already exist on your account |
| Pexels (`PEXELS_API_KEY`, optional) | cheaper direct stock alternative | https://www.pexels.com/api/ |
| Pixabay (`PIXABAY_API_KEY`, optional) | stock-video fallback, tried after InVideo stock | https://pixabay.com/service/about/api/ |
| Coverr (`COVERR_API_KEY`, optional) | stock-video fallback, free tier (50 req/hr) | https://coverr.co |
| InVideo | editing/export | no static key — device sign-in from the app (Connections & Settings) |

Gemini model IDs in `.env.example` are a snapshot verified against `ai.google.dev` docs on
2026-12-25; re-check before relying on them long-term, model names and prices change.

## Live, budgeted tests

`npm run test:live -w backend` runs real calls against whatever providers are configured,
using `PAID_SMOKE_TEST_MAX_USD` (default $1) as a hard ceiling. Set `RUN_LIVE_TESTS=true` in
`backend/.env` first. Never run as part of install/build/ordinary `npm run test`.

## What this is not

- Not a guarantee of views, monetization, or a specific monthly cost — the budget ledger
  tracks real, measured spend; forecasts are labeled as forecasts.
- Not a fully automatic cinematic generator — generated visual inserts are limited and
  budgeted; licensed stock and original stills come first.
- Not a publisher — no YouTube upload integration. You download/export and post yourself.
- Not multi-tenant or a SaaS — single owner, local SQLite, loopback-only backend.

## More detail

- `docs/architecture.md` — how the pieces fit together and why.
- `docs/verification-report.md` — implemented/tested vs. live-tested vs. waiting-on-you vs. blocked.
- `.env.example` — every configuration value, documented.
