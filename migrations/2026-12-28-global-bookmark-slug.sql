-- Make bookmark slugs globally unique so short links resolve cleanly at GET /go/:slug
-- without requiring a per-user prefix segment.
DROP INDEX IF EXISTS idx_bookmarks_slug;
CREATE UNIQUE INDEX IF NOT EXISTS idx_bookmarks_slug ON bookmarks (slug);
