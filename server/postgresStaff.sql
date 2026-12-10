-- ScrimBoard owns this schema. Run against a dedicated PostgreSQL database.
BEGIN;
CREATE SCHEMA IF NOT EXISTS scrimboard;
CREATE TABLE IF NOT EXISTS scrimboard.staff_account (
  id uuid PRIMARY KEY,
  email text NOT NULL UNIQUE CHECK (length(email) <= 254 AND email = lower(email)),
  kind text NOT NULL CHECK (kind IN ('organizer','admin')),
  password_hash text NOT NULL,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id,kind)
);
CREATE TABLE IF NOT EXISTS scrimboard.staff_session (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  actor uuid NOT NULL REFERENCES scrimboard.staff_account(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS staff_session_expiry ON scrimboard.staff_session(expires_at);
CREATE TABLE IF NOT EXISTS scrimboard.staff_email_challenge (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  actor uuid NOT NULL REFERENCES scrimboard.staff_account(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  UNIQUE (actor)
);
CREATE TABLE IF NOT EXISTS scrimboard.organizer_profile (
  actor uuid PRIMARY KEY,
  kind text NOT NULL DEFAULT 'organizer' CHECK (kind = 'organizer'),
  status text NOT NULL DEFAULT 'starter' CHECK (status IN ('starter','pending','verified','rejected')),
  method text NOT NULL DEFAULT '' CHECK (method IN ('','dns','manual')),
  target text NOT NULL DEFAULT '',
  proof text NOT NULL DEFAULT '',
  expires bigint NOT NULL DEFAULT 0,
  checked bigint NOT NULL DEFAULT 0,
  note text NOT NULL DEFAULT '',
  FOREIGN KEY (actor,kind) REFERENCES scrimboard.staff_account(id,kind) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS organizer_verified_target ON scrimboard.organizer_profile(target) WHERE status='verified' AND target <> '';
CREATE INDEX IF NOT EXISTS organizer_review_queue ON scrimboard.organizer_profile(status,actor);
CREATE TABLE IF NOT EXISTS scrimboard.organizer_review_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organizer uuid NOT NULL REFERENCES scrimboard.organizer_profile(actor),
  reviewer uuid NOT NULL REFERENCES scrimboard.staff_account(id),
  decision text NOT NULL CHECK (decision IN ('approve','reject','revoke','dns-verified')),
  note text NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
COMMIT;
