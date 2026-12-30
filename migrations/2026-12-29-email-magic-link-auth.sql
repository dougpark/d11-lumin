-- Email magic-link + 6-digit PIN auth with 30-day rolling HttpOnly sessions
-- Ported from fwtech_forum auth architecture.

-- Normalize existing user emails to lowercase for reliable case-insensitive lookup.
UPDATE users
SET email = LOWER(TRIM(email))
WHERE email IS NOT NULL AND email != LOWER(TRIM(email));

CREATE TABLE IF NOT EXISTS sessions (
  id           TEXT    PRIMARY KEY NOT NULL, -- SHA-256 hex of raw session token
  user_id      INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at   INTEGER NOT NULL,             -- Unix epoch ms
  user_agent   TEXT,
  ip_address   TEXT,
  last_seen_at INTEGER,                      -- Unix epoch ms
  created_at   INTEGER NOT NULL              -- Unix epoch ms
);

CREATE INDEX IF NOT EXISTS idx_sessions_user      ON sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_last_seen ON sessions (last_seen_at, user_id);

CREATE TABLE IF NOT EXISTS magic_tokens (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  email               TEXT    NOT NULL,
  token               TEXT    NOT NULL,      -- SHA-256 hex of raw magic link token
  code_hash           TEXT    NOT NULL,      -- SHA-256 hex of 6-digit PIN
  code_attempts       INTEGER NOT NULL DEFAULT 0,
  pending_slug_prefix TEXT,
  pending_full_name   TEXT,
  pending_invite_code TEXT,
  expires_at          INTEGER NOT NULL,      -- Unix epoch ms
  created_at          INTEGER NOT NULL       -- Unix epoch ms
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_magic_tokens_token_unique ON magic_tokens (token);
CREATE INDEX        IF NOT EXISTS idx_magic_tokens_email        ON magic_tokens (email);

CREATE TABLE IF NOT EXISTS magic_link_rate_limits (
  email             TEXT    PRIMARY KEY NOT NULL,
  minute_started_at INTEGER NOT NULL,        -- Unix epoch ms
  daily_started_at  INTEGER NOT NULL,        -- Unix epoch ms
  daily_count       INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS rate_limits (
  key               TEXT    PRIMARY KEY NOT NULL,
  window_started_at INTEGER NOT NULL,        -- Unix epoch ms
  count             INTEGER NOT NULL DEFAULT 0
);
