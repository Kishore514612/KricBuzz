# Architecture

## Runtime overview

```mermaid
flowchart LR
  Fans[Fans and admins] -->|HTTPS| Web[Next.js PWA]
  Web <-->|REST and WSS /ws| LB[API ingress / load balancer]
  LB --> API1[NestJS API and WebSocket hub]
  LB -. additional replicas, not multi-instance verified .-> API2[NestJS API and WebSocket hub]
  API1 <-->|SQL, transactions| PG[(PostgreSQL)]
  API2 <-->|SQL, transactions| PG
  API1 <-->|Pub/Sub, limits, simulator lock| Redis[(Redis)]
  API2 <-->|Pub/Sub, limits, simulator lock| Redis
  API1 -->|Ask, moderation, commentary, summaries| LLM[Gemini and Groq]
  API2 -->|Ask, moderation, commentary, summaries| LLM
  API1 -->|Wicket alerts| Push[Web Push service]
  API2 -->|Wicket alerts| Push
  Push --> Web
```

The web app loads the active innings through REST, then receives live balls
and other events over `/ws`. Ball history and chat replay are read from
PostgreSQL. A ball is committed before it is broadcast; commentary and innings
summaries are generated asynchronously so their AI calls do not hold up the
delivery path. Ask and chat moderation are request/response operations.

Each API process serves its own WebSocket connections. Redis Pub/Sub carries
events between processes; Redis also coordinates simulator ownership and
rate limits. Viewer counts are periodically shared as transient Pub/Sub
presence snapshots. Two-instance behavior is implemented but has not been
verified with a two-instance test.

## Relational model

The following entities and constraints come from
`apps/api/migrations/001_initial.sql` and
`apps/api/migrations/002_push_subscriptions.sql`. The migration runner also
creates `schema_migration` to record applied migration IDs.

```mermaid
erDiagram
  TEAM ||--o{ PLAYER : roster
  TEAM ||--o{ CRICKET_MATCH : team1
  TEAM ||--o{ CRICKET_MATCH : team2
  CRICKET_MATCH ||--o{ BALL : deliveries
  PLAYER ||--o{ BALL : batter
  PLAYER ||--o{ BALL : non_striker
  PLAYER ||--o{ BALL : bowler
  PLAYER o|--o{ BALL : dismissed_player
  APP_USER ||--o{ PREDICTION : submits
  CRICKET_MATCH ||--o{ PREDICTION : receives
  APP_USER ||--o{ CHAT_MESSAGE : writes
  CRICKET_MATCH ||--o{ CHAT_MESSAGE : contains
  CRICKET_MATCH ||--o{ PUSH_SUBSCRIPTION : notifies

  TEAM {
    text id PK
    text name
  }
  PLAYER {
    text id PK
    text team_id FK
    text name
    integer batting_order
  }
  APP_USER {
    text id PK
    text email UK
    text name
    text password_hash
    user_role role
    timestamptz created_at
  }
  CRICKET_MATCH {
    text id PK
    text team1_id FK
    text team2_id FK
    text status
    integer current_cycle
    jsonb simulator_state
    timestamptz created_at
  }
  BALL {
    text id PK
    text match_id FK
    bigint seq
    integer cycle
    smallint innings
    smallint over
    smallint legal_ball
    text batter_id FK
    text non_striker_id FK
    text bowler_id FK
    smallint runs_bat
    extra_type extra_type
    smallint extra_runs
    wicket_kind wicket_kind
    text wicket_player_id FK
    text commentary
    timestamptz created_at
  }
  PREDICTION {
    text id PK
    text user_id FK
    text match_id FK
    integer cycle
    smallint innings
    smallint over
    prediction_bucket bucket
    integer points
    timestamptz created_at
    timestamptz scored_at
  }
  CHAT_MESSAGE {
    text id PK
    text match_id FK
    text user_id FK
    varchar text
    timestamptz created_at
  }
  PUSH_SUBSCRIPTION {
    text id PK
    text match_id FK
    text endpoint UK
    text p256dh
    text auth
    timestamptz created_at
  }
```

Notable constraints and indexes:

- `app_user.email` has a unique case-insensitive index.
- Player batting order is unique within a team.
- Ball sequence is unique per match; match/sequence and match/cycle/innings/
  over indexes support replay and over queries. Ball columns constrain innings,
  over, legal-ball index, run values, extras, and wicket consistency.
- A user can submit one prediction per match/cycle/innings/over; a
  match/user index supports leaderboard reads.
- Chat text is limited to 1–300 characters; match/created-at/id is indexed for
  history reads.
- Push endpoints are unique, and deleting a match cascades to its push
  subscriptions.

## Trade-offs and scaling

- PostgreSQL is the durable source for scores, prediction results, chat, and
  commentary. This supports reconnect replay and data-grounded answers, but a
  reconnect storm can concentrate reads on the database; recent-ball replay
  is not backed by a dedicated in-memory cache.
- Redis Pub/Sub is lightweight for cross-process fan-out but is not durable.
  PostgreSQL sequence replay is the recovery mechanism if a live event is
  missed. Multi-instance event delivery has not been verified here.
- The simulator state is stored as JSONB for a single transactionally updated
  match state, while deliveries and user activity are normalized rows. The
  database constrains persisted ball fields, but does not validate the JSONB
  simulator-state shape.
- AI services are external dependencies. Commentary and innings-summary
  failures have template fallbacks; chat moderation fails closed when
  moderation is unavailable.
- The first expected limit at 100,000 fans is WebSocket fan-out: one ball
  every two seconds means about 50,000 ball messages per second, before chat.
  The current hub loops over local sockets in a Node.js process, so CPU,
  network bandwidth, and per-connection memory are likely to constrain a
  single process first. Redis Pub/Sub and API replicas provide a scaling path,
  but 100,000-fan capacity has not been tested. PostgreSQL replay load, Redis
  throughput, and AI-provider quotas are additional limits to measure.
