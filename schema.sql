-- =============================================================================
-- d11.me — D1 Schema
-- Snapshot of latest schema. Incremental updates should be applied via
-- Wrangler D1 migrations from the migrations/ directory.
-- =============================================================================

-- ─── Users ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS users (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  -- SHA-256 hex token used as the Bearer credential (store hashed, never plain)
  token_hash   TEXT    NOT NULL UNIQUE,
  slug_prefix  TEXT    NOT NULL UNIQUE,   -- e.g. "stephen" → d11.me/stephen/share/<tag>
  full_name    TEXT,
  email        TEXT    UNIQUE,
  phone        TEXT,
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),

  -- AI enrichment privacy gate: 0 = public bookmarks only, 1 = all bookmarks
  ai_allow_private INTEGER NOT NULL DEFAULT 0 CHECK (ai_allow_private IN (0, 1)),

  -- Admin flag: 1 = admin, 0 = regular user
  is_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1))
);

CREATE INDEX IF NOT EXISTS idx_users_token_hash   ON users (token_hash);
CREATE INDEX IF NOT EXISTS idx_users_slug_prefix  ON users (slug_prefix);

-- ─── Sessions & Magic-Link Auth (30-day rolling HttpOnly sessions) ───────────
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

-- ─── Bookmarks ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS bookmarks (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id         INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,

  -- Core link data
  url             TEXT    NOT NULL,
  slug            TEXT    NOT NULL,         -- user-chosen short-link name
  title           TEXT,                     -- fetched <title> or user-provided
  short_description TEXT,                   -- user note 
  full_text       TEXT,                     -- reserved: cleaned full page text
  favicon_url     TEXT,                     -- https://…/favicon.ico

  -- Visibility & state
  is_public       INTEGER NOT NULL DEFAULT 0 CHECK (is_public IN (0, 1)),
  is_archived     INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1)),

  -- Tags stored as a JSON array string, e.g. '["dev","tools","cloudflare"]'
  tag_list        TEXT    NOT NULL DEFAULT '[]',

  -- Analytics
  hit_count       INTEGER NOT NULL DEFAULT 0,
  last_accessed   TEXT,

  -- Expiration (optional TTL feature)
  expires_at      TEXT,

  -- Timestamps
  created_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),

  -- AI enrichment (populated by external daemon via /api/ai/*)
  ai_tags         TEXT    DEFAULT NULL,   -- JSON array, additive — never overwrites tag_list
  ai_summary      TEXT    DEFAULT NULL,   -- AI-generated summary, separate from short_description
  ai_processed_at TEXT    DEFAULT NULL,   -- NULL = not yet processed by AI

  -- Full-text fetch (populated by external daemon via /api/ft/*)
  full_text_processed_at TEXT DEFAULT NULL,   -- NULL = not yet fetched
  full_text_status       TEXT DEFAULT NULL,   -- NULL | 'completed' | 'fetch_failed'

  -- Synthesis digest (populated by external daemon via /api/synthesis/*)
  ai_synthesis            TEXT DEFAULT NULL,  -- AI-generated deep synthesis from full_text
  ai_synthesis_processed_at TEXT DEFAULT NULL, -- NULL = not yet processed

  -- Slugs are globally unique across all bookmarks (GET /go/:slug)
  UNIQUE (slug)
);

-- Fast lookup + global uniqueness for the redirect route GET /go/:slug
CREATE UNIQUE INDEX IF NOT EXISTS idx_bookmarks_slug           ON bookmarks (slug);
CREATE INDEX IF NOT EXISTS idx_bookmarks_user_id               ON bookmarks (user_id);
CREATE INDEX IF NOT EXISTS idx_bookmarks_created_at            ON bookmarks (created_at);
CREATE INDEX IF NOT EXISTS idx_bookmarks_is_public             ON bookmarks (is_public);
CREATE INDEX IF NOT EXISTS idx_bookmarks_ai_processed_at       ON bookmarks (ai_processed_at);
CREATE INDEX IF NOT EXISTS idx_bookmarks_full_text_status      ON bookmarks (full_text_status);
CREATE INDEX IF NOT EXISTS idx_bookmarks_ai_synthesis_at       ON bookmarks (ai_synthesis_processed_at);

-- ─── Shared tags: allow-list gating d11.me/:handle/share/:tag ────────────────
-- A row must exist for a (user_id, tag) pair for the share page to resolve —
-- this is the only thing that makes a tag "shareable", independent of is_public.
CREATE TABLE IF NOT EXISTS shared_tags (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  tag         TEXT    NOT NULL,
  view_count  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),

  UNIQUE (user_id, tag)
);

CREATE INDEX IF NOT EXISTS idx_shared_tags_user_id ON shared_tags (user_id);

-- ─── Click analytics (optional, for per-click referrer / heatmap data) ────────
CREATE TABLE IF NOT EXISTS click_events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  bookmark_id  INTEGER NOT NULL REFERENCES bookmarks (id) ON DELETE CASCADE,
  clicked_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  referrer     TEXT,
  user_agent   TEXT
);

CREATE INDEX IF NOT EXISTS idx_clicks_bookmark_id ON click_events (bookmark_id);
CREATE INDEX IF NOT EXISTS idx_clicks_clicked_at  ON click_events (clicked_at);

-- ─── API Tokens (programmatic access / v1 API / MCP / RSS) ───────────────────
--
-- Each user can issue multiple named tokens — one per consumer ("python script",
-- "claude agent", "n8n workflow").  Only the SHA-256 hash is stored; the raw
-- token is shown exactly once at creation time and never again.
--
-- scopes: JSON array of capability strings, e.g. '["posts:read","tags:read"]'
--   Current defined scopes: posts:read, posts:write, tags:read, tags:write
--   Use '["*"]' to grant all permissions.
--
-- expires_at: optional hard expiry.  NULL means the token never expires.
CREATE TABLE IF NOT EXISTS api_tokens (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name         TEXT    NOT NULL,               -- human label, e.g. "my python script"
  token_hash   TEXT    NOT NULL UNIQUE,        -- SHA-256(raw_token) hex — never store raw
  scopes       TEXT    NOT NULL DEFAULT '["posts:read","tags:read"]',
  last_used_at TEXT,                           -- updated on each successful auth
  expires_at   TEXT,                           -- ISO 8601 UTC, NULL = never
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_api_tokens_user_id    ON api_tokens (user_id);
CREATE INDEX IF NOT EXISTS idx_api_tokens_token_hash ON api_tokens (token_hash);

-- ─── User Settings (scoped JSON by app_id) ───────────────────────────────────
CREATE TABLE IF NOT EXISTS user_settings (
  user_id     INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  app_id      TEXT    NOT NULL,
  settings    JSON    NOT NULL DEFAULT '{}',
  updated_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  PRIMARY KEY (user_id, app_id)
) STRICT;

INSERT OR IGNORE INTO user_settings (user_id, app_id, settings)
  SELECT id, 'profile', '{}'
  FROM users;

INSERT OR IGNORE INTO user_settings (user_id, app_id, settings)
  SELECT id, 'system', '{}'
  FROM users;

-- ─── Chat Channels (V1) ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS channels (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT    NOT NULL,
  slug       TEXT    NOT NULL UNIQUE,
  type       TEXT    NOT NULL DEFAULT 'chat',
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- run once
-- ALTER TABLE channels ADD COLUMN type TEXT NOT NULL DEFAULT 'chat';

CREATE INDEX IF NOT EXISTS idx_channels_slug ON channels (slug);

-- Seed default channels
INSERT OR IGNORE INTO channels (name, slug) VALUES ('General', 'general');
INSERT OR IGNORE INTO channels (name, slug) VALUES ('Links', 'links');
INSERT OR IGNORE INTO channels (name, slug) VALUES ('AI', 'ai');
INSERT OR IGNORE INTO channels (name, slug) VALUES ('Meta', 'meta');

-- ─── Private Note Channels (V1) ────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS note_channels (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id          INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name             TEXT    NOT NULL,
  created_at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  last_modified_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  UNIQUE (user_id, name)
);

CREATE INDEX IF NOT EXISTS idx_note_channels_user_id ON note_channels (user_id, last_modified_at DESC);

-- ─── Private Notes (V1) ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS notes (
  note_id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id           INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  channel_id        INTEGER NOT NULL REFERENCES note_channels (id) ON DELETE CASCADE,
  pinned            INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  type              TEXT    NOT NULL DEFAULT 'note' CHECK (type IN ('note', 'tidbit')),
  content           TEXT    NOT NULL,
  upvotes           INTEGER NOT NULL DEFAULT 0,
  downvotes         INTEGER NOT NULL DEFAULT 0,
  tag_list          TEXT    NOT NULL DEFAULT '[]',
  ai_tags           TEXT    NOT NULL DEFAULT '[]',
  ai_summary        TEXT    NOT NULL DEFAULT '',
  ai_processed_at   TEXT    DEFAULT NULL,
  is_hidden         INTEGER NOT NULL DEFAULT 0 CHECK (is_hidden IN (0, 1)),
  created_at        TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  last_modified_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  is_public         INTEGER NOT NULL DEFAULT 0 CHECK (is_public IN (0, 1)),
  is_archived       INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1)),
  share_url         TEXT    NOT NULL DEFAULT '',
  share_expires_at  TEXT,
  attachment_count  INTEGER NOT NULL DEFAULT 0,

  -- Notes → Blog (global, admin-only publishing — see do_docs/notes-blog-plan.md)
  title             TEXT    NOT NULL DEFAULT '',
  excerpt           TEXT    NOT NULL DEFAULT '',
  slug              TEXT,
  is_blog           INTEGER NOT NULL DEFAULT 0 CHECK (is_blog IN (0, 1)),
  is_published      INTEGER NOT NULL DEFAULT 0 CHECK (is_published IN (0, 1)),
  published_at      TEXT
);

CREATE INDEX IF NOT EXISTS idx_notes_user_channel_sort ON notes (user_id, channel_id, pinned DESC, last_modified_at DESC, note_id DESC);
CREATE INDEX IF NOT EXISTS idx_notes_user_archived     ON notes (user_id, is_archived);
CREATE INDEX IF NOT EXISTS idx_notes_user_modified     ON notes (user_id, last_modified_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_slug        ON notes (slug) WHERE slug IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notes_blog_feed          ON notes (is_blog, is_published, published_at DESC);

-- ─── Health Entries (V1) ───────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS health_entries (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id        INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  weight         REAL,
  glucose_level  REAL,
  blood_pressure TEXT,
  heart_rate     INTEGER,
  note           TEXT,
  timestamp      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  created_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  deleted_at     TEXT,

  CHECK (weight IS NULL OR (weight >= 0 AND weight <= 2000)),
  CHECK (glucose_level IS NULL OR (glucose_level >= 0 AND glucose_level <= 2000)),
  CHECK (heart_rate IS NULL OR (heart_rate >= 0 AND heart_rate <= 300))
);

CREATE INDEX IF NOT EXISTS idx_health_entries_user_timestamp
  ON health_entries (user_id, timestamp DESC);

CREATE INDEX IF NOT EXISTS idx_health_entries_user_deleted
  ON health_entries (user_id, deleted_at);

CREATE INDEX IF NOT EXISTS idx_health_entries_user_created
  ON health_entries (user_id, created_at DESC);

-- ─── Food Entries (V1) ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS food_entries (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id           INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  feel              TEXT,
  energy            TEXT,
  location          TEXT NOT NULL DEFAULT 'home',
  location_exif     TEXT,
  time_of_day       TEXT,
  ai_generated_tags TEXT,
  ai_summary        TEXT,
  note              TEXT,
  image_url         TEXT,
  timestamp         TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  created_at        TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at        TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  deleted_at        TEXT,

  CHECK (feel IS NULL OR feel IN ('happy', 'sad')),
  CHECK (energy IS NULL OR energy IN ('energized', 'sluggish')),
  CHECK (location IN ('home', 'away')),
  CHECK (time_of_day IS NULL OR time_of_day IN ('breakfast', 'lunch', 'dinner', 'late-night'))
);

CREATE INDEX IF NOT EXISTS idx_food_entries_user_timestamp
  ON food_entries (user_id, timestamp DESC);

CREATE INDEX IF NOT EXISTS idx_food_entries_user_deleted
  ON food_entries (user_id, deleted_at);

-- ─── Note Attachments (V1 schema only; feature later) ──────────────────────
CREATE TABLE IF NOT EXISTS attachments (
  attachment_id    INTEGER PRIMARY KEY AUTOINCREMENT,
  attachment_slug  TEXT    NOT NULL UNIQUE,
  owner_user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  filename         TEXT    NOT NULL,
  content_type     TEXT    NOT NULL,
  size             INTEGER NOT NULL,
  url              TEXT    NOT NULL,
  file_last_modified TEXT  DEFAULT NULL,
  file_category    TEXT    DEFAULT NULL,
  file_etag        TEXT    DEFAULT NULL,
  deleted_at       TEXT    DEFAULT NULL,
  cache_version    INTEGER NOT NULL DEFAULT 1,
  tag_list         TEXT    NOT NULL DEFAULT '[]',
  summary          TEXT    NOT NULL DEFAULT '',
  ai_tags          TEXT    NOT NULL DEFAULT '[]',
  ai_summary       TEXT    NOT NULL DEFAULT '',
  ai_processed_at  TEXT    DEFAULT NULL,
  created_at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),

  -- Notes → Blog: per-attachment copy in CDN_BUCKET, set on publish, cleared on unpublish
  cdn_key          TEXT    DEFAULT NULL,
  cdn_url          TEXT    DEFAULT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_attachments_attachment_slug ON attachments (attachment_slug);
CREATE INDEX IF NOT EXISTS idx_attachments_owner_user_id ON attachments (owner_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_attachments_deleted_at ON attachments (deleted_at);
CREATE INDEX IF NOT EXISTS idx_attachments_ai_processed_at ON attachments (ai_processed_at);
CREATE INDEX IF NOT EXISTS idx_attachments_queue_pending ON attachments (deleted_at, ai_processed_at, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_attachments_cdn_key ON attachments (cdn_key);

CREATE TABLE IF NOT EXISTS attachment_list (
  note_id        INTEGER NOT NULL REFERENCES notes (note_id) ON DELETE CASCADE,
  sort_order     INTEGER NOT NULL DEFAULT 0,
  attachment_id  INTEGER NOT NULL REFERENCES attachments (attachment_id) ON DELETE CASCADE,
  PRIMARY KEY (note_id, attachment_id)
);

CREATE INDEX IF NOT EXISTS idx_attachment_list_note_id ON attachment_list (note_id, sort_order ASC);

-- ─── Drive Objects (V1) ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS drive_items (
  drive_item_id   INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id         INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  parent_id       INTEGER REFERENCES drive_items (drive_item_id) ON DELETE CASCADE,
  kind            TEXT    NOT NULL CHECK (kind IN ('folder', 'file')),
  display_name    TEXT    NOT NULL,
  is_public       INTEGER NOT NULL DEFAULT 0 CHECK (is_public IN (0, 1)),
  deleted_at      TEXT    DEFAULT NULL,
  created_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_drive_items_user_parent ON drive_items (user_id, parent_id, deleted_at, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_drive_items_user_kind ON drive_items (user_id, kind, deleted_at, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_drive_items_user_name ON drive_items (user_id, display_name);

CREATE TABLE IF NOT EXISTS drive_list (
  drive_item_id   INTEGER NOT NULL REFERENCES drive_items (drive_item_id) ON DELETE CASCADE,
  attachment_id   INTEGER NOT NULL REFERENCES attachments (attachment_id) ON DELETE CASCADE,
  PRIMARY KEY (drive_item_id, attachment_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_drive_list_drive_item_id ON drive_list (drive_item_id);
CREATE INDEX IF NOT EXISTS idx_drive_list_attachment_id ON drive_list (attachment_id);

-- ─── Chats (V1) ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS chats (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id  INTEGER NOT NULL REFERENCES channels (id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  parent_id   INTEGER REFERENCES chats (id) ON DELETE CASCADE,
  content     TEXT    NOT NULL,
  upvotes     INTEGER NOT NULL DEFAULT 0,
  downvotes   INTEGER NOT NULL DEFAULT 0,
  reported    INTEGER NOT NULL DEFAULT 0 CHECK (reported IN (0, 1)),
  is_hidden   INTEGER NOT NULL DEFAULT 0 CHECK (is_hidden IN (0, 1)),
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),

  -- Replies are one level deep in V1
  CHECK (parent_id IS NULL OR parent_id != id)
);

CREATE INDEX IF NOT EXISTS idx_chats_channel_created ON chats (channel_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_chats_parent_id       ON chats (parent_id);
CREATE INDEX IF NOT EXISTS idx_chats_reported_hidden ON chats (reported, is_hidden);

-- Per-user vote state to keep vote operations idempotent.
CREATE TABLE IF NOT EXISTS chat_votes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id    INTEGER NOT NULL REFERENCES chats (id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  vote       INTEGER NOT NULL CHECK (vote IN (-1, 1)),
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  UNIQUE (chat_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_chat_votes_chat_id ON chat_votes (chat_id);
CREATE INDEX IF NOT EXISTS idx_chat_votes_user_id ON chat_votes (user_id);

-- Chat attachments (images + PDFs stored in R2)
CREATE TABLE IF NOT EXISTS chat_attachments (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id      INTEGER NOT NULL REFERENCES chats (id) ON DELETE CASCADE,
  user_id      INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  filename     TEXT    NOT NULL,
  content_type TEXT    NOT NULL,
  size         INTEGER NOT NULL,
  r2_key       TEXT    NOT NULL,
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_chat_attachments_chat_id ON chat_attachments (chat_id);

-- ─── AI Requests (track Ollama call usage and performance) ────────────────────
CREATE TABLE IF NOT EXISTS ai_requests (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id          INTEGER NOT NULL REFERENCES channels (id) ON DELETE CASCADE,
  message_id          INTEGER NOT NULL REFERENCES chats (id) ON DELETE CASCADE,
  user_id             INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  ai_message_id       INTEGER REFERENCES chats (id) ON DELETE CASCADE,
  status              TEXT    NOT NULL CHECK (status IN ('pending', 'success', 'timeout', 'error')),
  response_time_ms    INTEGER,
  error_message       TEXT,
  created_at          TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_ai_requests_user_id     ON ai_requests (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_requests_message_id  ON ai_requests (message_id);
CREATE INDEX IF NOT EXISTS idx_ai_requests_channel_id  ON ai_requests (channel_id);

-- ─── Invite Codes (invite-only registration) ─────────────────────────────────
--
-- Registration always requires a valid, unrevoked, unexpired, not-fully-used
-- invite code. Codes are not tied to an email — anyone holding the code (URL
-- query param) can redeem it up to max_uses times.
--
-- Redemption must use an atomic UPDATE ... WHERE ... (see db/invites.ts
-- redeemInviteCode) rather than a SELECT-then-UPDATE, since D1/Workers has no
-- interactive multi-statement transactions to guard against a race between
-- two simultaneous redemptions of the same single-use code.
CREATE TABLE IF NOT EXISTS invite_codes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  code        TEXT    NOT NULL UNIQUE,          -- 32-byte hex token (crypto-random)
  created_by  INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  note        TEXT,                             -- optional admin-facing label
  max_uses    INTEGER NOT NULL DEFAULT 1 CHECK (max_uses >= 1),
  use_count   INTEGER NOT NULL DEFAULT 0,
  expires_at  TEXT    NOT NULL,                 -- ISO 8601 UTC, app-computed (default now+7d)
  revoked_at  TEXT,                             -- nullable; set when an admin revokes it
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_invite_codes_code       ON invite_codes (code);
CREATE INDEX IF NOT EXISTS idx_invite_codes_created_by        ON invite_codes (created_by);
CREATE INDEX IF NOT EXISTS idx_invite_codes_status_lookup     ON invite_codes (revoked_at, expires_at);

-- ─── Invite Redemptions (audit trail — who registered with which code) ──────
CREATE TABLE IF NOT EXISTS invite_redemptions (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  invite_code_id   INTEGER NOT NULL REFERENCES invite_codes (id) ON DELETE CASCADE,
  user_id          INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_invite_redemptions_invite_code_id ON invite_redemptions (invite_code_id);
CREATE INDEX IF NOT EXISTS idx_invite_redemptions_user_id        ON invite_redemptions (user_id);

-- ─── RSS Feeds (seed rows managed via SQL, admin UI in V2) ───────────────────
CREATE TABLE IF NOT EXISTS rss_feeds (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  url             TEXT    NOT NULL UNIQUE,
  name            TEXT    NOT NULL,
  is_active       INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  last_fetched_at TEXT,
  created_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- ─── RSS Items (auto-expire after 30 days, separate from user bookmarks) ─────
CREATE TABLE IF NOT EXISTS rss_items (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  feed_id      INTEGER NOT NULL REFERENCES rss_feeds (id) ON DELETE CASCADE,

  -- Deduplication key — use RSS <guid> or fall back to URL
  guid         TEXT    NOT NULL UNIQUE,

  url          TEXT    NOT NULL,
  title        TEXT,
  summary      TEXT,                           -- <description> snippet, plain text

  -- Tags derived from RSS <category> fields + title keyword extraction
  tag_list     TEXT    NOT NULL DEFAULT '[]',

  published_at    TEXT,                         -- RSS <pubDate> normalised to ISO 8601 UTC
  expires_at      TEXT    NOT NULL,             -- created_at + 30 days, enforced at ingest
  created_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),

  -- AI enrichment (populated by external daemon via /api/ai/*)
  ai_tags         TEXT    DEFAULT NULL,         -- JSON array, additive alongside tag_list
  ai_summary      TEXT    DEFAULT NULL,         -- clean AI-generated summary
  ai_processed_at TEXT    DEFAULT NULL          -- NULL = not yet processed by AI
);

CREATE INDEX IF NOT EXISTS idx_rss_items_guid            ON rss_items (guid);
CREATE INDEX IF NOT EXISTS idx_rss_items_expires_at      ON rss_items (expires_at);
CREATE INDEX IF NOT EXISTS idx_rss_items_feed_id         ON rss_items (feed_id);
CREATE INDEX IF NOT EXISTS idx_rss_items_tag_list        ON rss_items (tag_list);
CREATE INDEX IF NOT EXISTS idx_rss_items_ai_processed_at ON rss_items (ai_processed_at);
-- Covering indexes for the news feed's ORDER BY published_at (all + per-source)
CREATE INDEX IF NOT EXISTS idx_rss_items_feed_published  ON rss_items (feed_id, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_rss_items_published_at    ON rss_items (published_at DESC);

-- ─── RSS Items Full-Text Search (FTS5) ───────────────────────────────────────
-- Content table mirrors rss_items; rowid = rss_items.id.
-- Searches across title, summary, ai_summary, and tag_list.
CREATE VIRTUAL TABLE IF NOT EXISTS rss_items_fts USING fts5(
  title,
  summary,
  ai_summary,
  tag_list,
  content=rss_items,
  content_rowid=id
);

CREATE TRIGGER IF NOT EXISTS rss_items_fts_ai
  AFTER INSERT ON rss_items BEGIN
    INSERT INTO rss_items_fts(rowid, title, summary, ai_summary, tag_list)
    VALUES (new.id, new.title, new.summary, new.ai_summary, new.tag_list);
  END;

CREATE TRIGGER IF NOT EXISTS rss_items_fts_ad
  AFTER DELETE ON rss_items BEGIN
    INSERT INTO rss_items_fts(rss_items_fts, rowid, title, summary, ai_summary, tag_list)
    VALUES ('delete', old.id, old.title, old.summary, old.ai_summary, old.tag_list);
  END;

CREATE TRIGGER IF NOT EXISTS rss_items_fts_au
  AFTER UPDATE ON rss_items BEGIN
    INSERT INTO rss_items_fts(rss_items_fts, rowid, title, summary, ai_summary, tag_list)
    VALUES ('delete', old.id, old.title, old.summary, old.ai_summary, old.tag_list);
    INSERT INTO rss_items_fts(rowid, title, summary, ai_summary, tag_list)
    VALUES (new.id, new.title, new.summary, new.ai_summary, new.tag_list);
  END;

-- ─── Full-Text Search (FTS5) ──────────────────────────────────────────────────
-- Content table mirrors bookmarks; rowid = bookmarks.id.
-- Searches across title, short_description, ai_summary, tag_list, and url.
CREATE VIRTUAL TABLE IF NOT EXISTS bookmarks_fts USING fts5(
  title,
  short_description,
  ai_summary,
  tag_list,
  url,
  content=bookmarks,
  content_rowid=id
);

-- Keep the FTS index in sync with the bookmarks table
CREATE TRIGGER IF NOT EXISTS bookmarks_fts_ai
  AFTER INSERT ON bookmarks BEGIN
    INSERT INTO bookmarks_fts(rowid, title, short_description, ai_summary, tag_list, url)
    VALUES (new.id, new.title, new.short_description, new.ai_summary, new.tag_list, new.url);
  END;

CREATE TRIGGER IF NOT EXISTS bookmarks_fts_ad
  AFTER DELETE ON bookmarks BEGIN
    INSERT INTO bookmarks_fts(bookmarks_fts, rowid, title, short_description, ai_summary, tag_list, url)
    VALUES ('delete', old.id, old.title, old.short_description, old.ai_summary, old.tag_list, old.url);
  END;

CREATE TRIGGER IF NOT EXISTS bookmarks_fts_au
  AFTER UPDATE ON bookmarks BEGIN
    INSERT INTO bookmarks_fts(bookmarks_fts, rowid, title, short_description, ai_summary, tag_list, url)
    VALUES ('delete', old.id, old.title, old.short_description, old.ai_summary, old.tag_list, old.url);
    INSERT INTO bookmarks_fts(rowid, title, short_description, ai_summary, tag_list, url)
    VALUES (new.id, new.title, new.short_description, new.ai_summary, new.tag_list, new.url);
  END;

-- ─── Chat Full-Text Search (FTS5) ───────────────────────────────────────────
-- Content table mirrors chats; rowid = chats.id.
CREATE VIRTUAL TABLE IF NOT EXISTS chats_fts USING fts5(
  content,
  content=chats,
  content_rowid=id
);

CREATE TRIGGER IF NOT EXISTS chats_fts_ai
  AFTER INSERT ON chats BEGIN
    INSERT INTO chats_fts(rowid, content)
    VALUES (new.id, new.content);
  END;

CREATE TRIGGER IF NOT EXISTS chats_fts_ad
  AFTER DELETE ON chats BEGIN
    INSERT INTO chats_fts(chats_fts, rowid, content)
    VALUES ('delete', old.id, old.content);
  END;

CREATE TRIGGER IF NOT EXISTS chats_fts_au
  AFTER UPDATE ON chats BEGIN
    INSERT INTO chats_fts(chats_fts, rowid, content)
    VALUES ('delete', old.id, old.content);
    INSERT INTO chats_fts(rowid, content)
    VALUES (new.id, new.content);
  END;

-- ─── Notes Full-Text Search (FTS5) ──────────────────────────────────────────
CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
  content,
  tag_list,
  ai_tags,
  ai_summary,
  content=notes,
  content_rowid=note_id
);

CREATE TRIGGER IF NOT EXISTS notes_fts_ai
  AFTER INSERT ON notes BEGIN
    INSERT INTO notes_fts(rowid, content, tag_list, ai_tags, ai_summary)
    VALUES (new.note_id, new.content, new.tag_list, new.ai_tags, new.ai_summary);
  END;

CREATE TRIGGER IF NOT EXISTS notes_fts_ad
  AFTER DELETE ON notes BEGIN
    INSERT INTO notes_fts(notes_fts, rowid, content, tag_list, ai_tags, ai_summary)
    VALUES ('delete', old.note_id, old.content, old.tag_list, old.ai_tags, old.ai_summary);
  END;

CREATE TRIGGER IF NOT EXISTS notes_fts_au
  AFTER UPDATE ON notes BEGIN
    INSERT INTO notes_fts(notes_fts, rowid, content, tag_list, ai_tags, ai_summary)
    VALUES ('delete', old.note_id, old.content, old.tag_list, old.ai_tags, old.ai_summary);
    INSERT INTO notes_fts(rowid, content, tag_list, ai_tags, ai_summary)
    VALUES (new.note_id, new.content, new.tag_list, new.ai_tags, new.ai_summary);
  END;


-- September 2, 2026 - Cloudflare stopped d1 due to over use
-- added new indexes to improve query performance
-- Fixes the 4.74M row scan query
CREATE INDEX IF NOT EXISTS idx_bookmarks_user_url ON bookmarks(user_id, url);

-- Fixes the 607k row scan query
CREATE INDEX IF NOT EXISTS idx_bookmarks_user ON bookmarks(user_id);