# Krikbuzz Live

A mobile-first live cricket match centre. The requirements and resolved
clarifications are in [`docs/requirements-clarifications.md`](docs/requirements-clarifications.md).
Environment and deployment settings are documented in
[`docs/configuration.md`](docs/configuration.md).

## Current implementation

- Next.js match centre at `http://localhost:3000`
- Installable PWA with an offline last-saved scorecard and sequence-based ball recovery
- Offline storage is limited to app assets and scorecard data; auth and chat data are not cached
- NestJS REST API at `http://localhost:3001/api` and WebSocket at `/ws`
- PostgreSQL persistence for matches, balls, users, predictions, and chat
- Redis-backed per-user rate limits, simulator coordination, and multi-instance events
- Optional browser push notifications for wickets; enable them in the match centre
- Gemini/Groq Ask and commentary; Ask falls back to keyword matching and commentary to templates
- User and endpoint contracts are recorded in `docs/requirements-clarifications.md`

The app requires PostgreSQL and Redis. Ask, chat moderation, and generated
commentary use the configured AI providers when available; chat moderation
returns 503 when no provider is available.

## Run locally

1. Install Node.js 20.9+, PostgreSQL, and Redis. See
   [`docs/configuration.md`](docs/configuration.md) for Windows setup steps.
2. Copy `.env.example` to `.env`; set `DATABASE_URL`, `REDIS_URL`, and a
   `JWT_SECRET` of at least 32 characters. Set `ADMIN_EMAIL` and
   `ADMIN_PASSWORD` (at least 8 characters) to seed the simulator admin.
3. Install dependencies with `npm install`.
4. Start the PostgreSQL and Redis services you installed.
5. Apply the schema and demo data with `npm run db:migrate` and `npm run db:seed`.
6. Start the client and API with `npm run dev`, then sign in with the seeded
   admin credentials or create a fan account.

`npm run build` builds both applications, `npm run typecheck` checks both
workspaces, and `npm test` runs the API contract and service tests. Configure
`GEMINI_API_KEY` and/or `GROQ_API_KEY` for AI-backed Ask, moderation, and
commentary. The API uses keyword/template fallbacks for Ask/commentary; chat
moderation deliberately fails closed if AI moderation is unavailable.
Configure VAPID keys as described in `docs/configuration.md` to enable wicket
push alerts. Ask answers can be read aloud using the browser's speech synthesis.

