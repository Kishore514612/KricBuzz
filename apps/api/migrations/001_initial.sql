CREATE TYPE user_role AS ENUM ('fan', 'admin');
CREATE TYPE extra_type AS ENUM ('wide', 'noball', 'bye', 'legbye');
CREATE TYPE wicket_kind AS ENUM ('bowled', 'caught', 'lbw', 'runout');
CREATE TYPE prediction_bucket AS ENUM ('0-5', '6-10', '11+');

CREATE TABLE team (
  id text PRIMARY KEY,
  name text NOT NULL
);

CREATE TABLE player (
  id text PRIMARY KEY,
  team_id text NOT NULL REFERENCES team(id),
  name text NOT NULL,
  batting_order integer NOT NULL,
  UNIQUE (team_id, batting_order)
);

CREATE TABLE app_user (
  id text PRIMARY KEY,
  email text NOT NULL,
  name text NOT NULL,
  password_hash text NOT NULL,
  role user_role NOT NULL DEFAULT 'fan',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX app_user_email_ci ON app_user (lower(email));

CREATE TABLE cricket_match (
  id text PRIMARY KEY,
  team1_id text NOT NULL REFERENCES team(id),
  team2_id text NOT NULL REFERENCES team(id),
  status text NOT NULL DEFAULT 'live',
  current_cycle integer NOT NULL DEFAULT 1,
  simulator_state jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ball (
  id text PRIMARY KEY,
  match_id text NOT NULL REFERENCES cricket_match(id),
  seq bigint NOT NULL,
  cycle integer NOT NULL,
  innings smallint NOT NULL CHECK (innings IN (1, 2)),
  over smallint NOT NULL CHECK (over BETWEEN 0 AND 19),
  legal_ball smallint NOT NULL CHECK (legal_ball BETWEEN 0 AND 6),
  batter_id text NOT NULL REFERENCES player(id),
  non_striker_id text NOT NULL REFERENCES player(id),
  bowler_id text NOT NULL REFERENCES player(id),
  runs_bat smallint NOT NULL CHECK (runs_bat BETWEEN 0 AND 6),
  extra_type extra_type,
  extra_runs smallint NOT NULL DEFAULT 0 CHECK (extra_runs BETWEEN 0 AND 7),
  wicket_kind wicket_kind,
  wicket_player_id text REFERENCES player(id),
  commentary text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (match_id, seq),
  CHECK ((wicket_kind IS NULL) = (wicket_player_id IS NULL)),
  CHECK (extra_type IS NOT NULL OR extra_runs = 0),
  CHECK (extra_type IS NULL OR extra_runs = 1),
  CHECK (extra_type NOT IN ('wide', 'noball') OR wicket_kind IS NULL),
  CHECK (extra_type <> 'noball' OR runs_bat = 0)
);
CREATE INDEX ball_match_seq ON ball (match_id, seq);
CREATE INDEX ball_match_over ON ball (match_id, cycle, innings, over);

CREATE TABLE prediction (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES app_user(id),
  match_id text NOT NULL REFERENCES cricket_match(id),
  cycle integer NOT NULL,
  innings smallint NOT NULL CHECK (innings IN (1, 2)),
  over smallint NOT NULL CHECK (over BETWEEN 0 AND 19),
  bucket prediction_bucket NOT NULL,
  points integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  scored_at timestamptz,
  UNIQUE (user_id, match_id, cycle, innings, over)
);
CREATE INDEX prediction_match_user ON prediction (match_id, user_id);

CREATE TABLE chat_message (
  id text PRIMARY KEY,
  match_id text NOT NULL REFERENCES cricket_match(id),
  user_id text NOT NULL REFERENCES app_user(id),
  text varchar(300) NOT NULL CHECK (char_length(text) BETWEEN 1 AND 300),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chat_match_created ON chat_message (match_id, created_at, id);
