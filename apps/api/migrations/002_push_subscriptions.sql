CREATE TABLE push_subscription (
  id text PRIMARY KEY,
  match_id text NOT NULL REFERENCES cricket_match(id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX push_subscription_match_id ON push_subscription (match_id);
