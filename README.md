# Krikbuzz Live

A mobile-first live cricket match centre. The requirements and resolved
clarifications are in [`docs/requirements-clarifications.md`](docs/requirements-clarifications.md).
Environment and deployment settings are documented in
[`docs/configuration.md`](docs/configuration.md).

## Live deployment

- Web app: [https://kricbuzz-psi.vercel.app](https://kricbuzz-psi.vercel.app)
- API: [https://cricbuzz-0bz3.onrender.com/api](https://cricbuzz-0bz3.onrender.com/api)

## Current implementation

- Next.js match centre at `http://localhost:3000`
- Installable PWA that loads only the active innings, saves that innings for offline use, and recovers missed balls by sequence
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

## Architecture and scaling

See [`ARCHITECTURE.md`](ARCHITECTURE.md) for the Mermaid diagrams, migration
data model, runtime flows, trade-offs, and scaling limits.

## Feature status

Statuses describe the implementation in this repository. “Done” does not
claim that every possible browser/device combination has been independently
certified.

| SRS item | Feature | Status | Evidence / limits |
|---|---|---|---|
| M1 | Authentication and roles | Done | Signup/login, hashed passwords, expiring bearer tokens, fan/admin roles, and contract tests. |
| M2 | Live feed and scorecard | Done | Persisted sequence feed, active-innings scorecard, extras-aware totals, and offline scorecard recovery. |
| M3 | Real-time delivery | Done | WebSocket replay/gap recovery and the live 50-client test passed the one-second delivery target. |
| M4 | Predictions and leaderboard | Done | Server-side locking/scoring, uniqueness constraint, and ordered leaderboard. |
| M5 | Fan chat and moderation | Done | Authenticated chat, limits, local blocklist plus LLM moderation, and fail-closed provider errors. |
| M6 | AI commentary (M6a) and Ask the match (M6b) | Done | Async grounded commentary and stored-data Ask queries with provider fallbacks and tests. |
| M7 | Product quality | Partial | Responsive layout, connection/error states, keyboard focus styling, and labelled controls exist; full accessibility and viewport acceptance has not been independently verified. |
| G1 | Two hubs sharing events through Redis Pub/Sub | Partial | Redis Pub/Sub fan-out is implemented; two-instance behavior is not verified. |
| G2 | AI innings summary with three highlights | Done | Summary is generated from stored innings data asynchronously, with three highlights and a template fallback. |
| Bonus | Optional live-link feature | Partial | Push notifications and offline PWA are implemented; voice input is not done, and optional-feature acceptance on the live link is not independently verified. |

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

## Test fan login

There is no fixed demo fan login seeded by the project. The seed script creates
the demo match and players, and creates an admin only when `ADMIN_EMAIL` and
`ADMIN_PASSWORD` are configured. To test fan-only features, use **Sign up** in
the web app with a name, email, and password (at least 8 characters); then use
that email and password with **Sign in**. Signup assigns the `fan` role.

## AI usage log

- GitHub Copilot: coding and audits.
- Claude: the SRS, decisions, and deployment help.
- Gemini and Groq: AI providers used inside the app.

To exercise WebSocket fan-out against a live or staging URL, run:

```powershell
npm run test:ws-load -w @krikbuzz/api -- "wss://your-api-host/ws?matchId=demo" 60
```

The script connects 50 clients, checks that each observed ball reaches all
clients within one second, fails if any client's gap between consecutive balls
exceeds three seconds, then verifies replay using `since`. It reports the
slowest first-to-last client arrival, per-client `createdAt`-to-receipt
latencies, missed sequence numbers, and replay result. The latter latency
adjusts for clock offset using the WebSocket handshake's HTTP `Date` header;
the estimate is coarse (one-second header precision) and cannot account for
any clock difference between the CDN/proxy and API process.

Latest live run against `https://cricbuzz-0bz3.onrender.com` (60 seconds):

- 50 clients each received 17 measured balls; slowest first-to-last arrival
  was 149 ms, with 0 balls outside the one-second window and 0 sequence gaps.
- All clients received the replayed ball: `since=4158` returned `seq=4159`.
- Clock-adjusted per-client average `createdAt`-to-receipt estimates ranged
  from -30.5 ms to -12.6 ms; per-client extrema ranged from -39 ms to 116 ms.
  The clock offset estimate was +1311 ms with estimated uncertainty of
  +/-716 ms, excluding unknown CDN/proxy-to-API clock skew. Treat these
  creation-to-receipt figures as approximate, not precise one-way latency;
  the negative estimates are within that uncertainty.

