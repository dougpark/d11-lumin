// src/index.ts — Cloudflare Worker entry point (Hono)

import { Hono } from 'hono'
import type { Context } from 'hono'
import { cors } from 'hono/cors'
import type { User, ApiToken } from './db/types.ts'
import { authMiddleware, resolveOptionalSession } from './middleware/authMiddleware.ts'
import { apiTokenMiddleware } from './middleware/apiTokenMiddleware.ts'
import authRoutes from './routes/auth.ts'
import bookmarkRoutes from './routes/bookmarks.ts'
import v1Routes from './routes/v1.ts'
import settingsRoutes from './routes/settings.ts'
import notificationsRoutes from './routes/notifications.ts'
import chatRoutes from './routes/chat.ts'
import notesRoutes from './routes/notes.ts'
import driveRoutes from './routes/drive.ts'
import healthRoutes from './routes/health.ts'
import foodRoutes from './routes/food.ts'
import cdnRoutes from './routes/cdn.ts'
import blogRoutes from './routes/blog.ts'
import { getBookmarkBySlug, recordClick } from './db/bookmarks.ts'
import { getUserBySlugPrefix } from './db/users.ts'
import { SESSION_COOKIE } from './db/sessions.ts'
import type { EmailBinding } from './utils/email.ts'
import { getSharedTag, incrementSharedTagViews } from './db/sharedTags.ts'
import { createInviteCode, listInviteCodes, revokeInviteCode, getInviteRedemptions } from './db/invites.ts'
import { getSetting } from './db/user_settings.ts'
import { getCookie } from 'hono/cookie'
import { fetchFeed, buildTagList, extractKeywords } from './utils/rss.ts'
import { renderHeader } from './utils/header.ts'
import { getBlogPostBySlug, listBlogArchive, listBlogAttachments, listBlogAttachmentsForNotes, listBlogPosts, listBlogPostsForRss, listBlogPostsForSitemap } from './db/blog.ts'
import { BLOG_PAGE_SIZE, rewriteContentToCdnUrls } from './routes/blog.ts'
import { renderMarkdownToHtml } from './utils/markdown.ts'
import {
  createAttachmentDownloadToken,
  getTokenSecret,
  verifyAttachmentDownloadToken,
} from './utils/attachmentTokens.ts'
// @ts-expect-error — text module loaded by Wrangler rule
import landingHtml from './client/landing.html'
// @ts-expect-error — text module loaded by Wrangler rule
import stationHtml from './client/station.html'
// @ts-expect-error — text module loaded by Wrangler rule
import exploreHtml from './client/explore.html'
// @ts-expect-error — text module loaded by Wrangler rule
import hexploreHtml from './client/hexplore.html'
// @ts-expect-error — text module loaded by Wrangler rule
import shareTagHtml from './client/share.html'
// @ts-expect-error — text module loaded by Wrangler rule
import importPinboardHtml from './client/import-pinboard.html'
// @ts-expect-error — text module loaded by Wrangler rule
import importBrowserHtml from './client/import-browser.html'
// @ts-expect-error — text module loaded by Wrangler rule
import newsHtml from './client/news.html'
// @ts-expect-error — text module loaded by Wrangler rule
import adminHtml from './client/admin.html'
// @ts-expect-error — text module loaded by Wrangler rule
import analyticsHtml from './client/analytics.html'
// @ts-expect-error — text module loaded by Wrangler rule
import settingsHtml from './client/settings.html'
// @ts-expect-error — text module loaded by Wrangler rule
import homepageHtml from './client/homepage.html'
// @ts-expect-error — text module loaded by Wrangler rule
import mobileHtml from './client/m.html'
// @ts-expect-error — text module loaded by Wrangler rule
import healthReportHtml from './client/health-report.html'
// @ts-expect-error — text module loaded by Wrangler rule
import startHtml from './client/start.html'
// @ts-expect-error — text module loaded by Wrangler rule
import cdnHtml from './client/cdn.html'
// @ts-expect-error — text module loaded by Wrangler rule
import blogHtml from './client/blog.html'

// ─── Environment bindings (declared in wrangler.toml) ─────────────────────────
export type Env = {
  DB: D1Database
  ATTACHMENTS: R2Bucket
  FOOD_ENTRIES: R2Bucket
  CDN_BUCKET: R2Bucket
  TOKEN_SECRET: string
  ENVIRONMENT: string
  AI: Ai
  IMAGES: ImagesBinding
  AI_BOOKMARK_MODEL: string
  OLLAMA_URL: string
  CF_ACCESS_CLIENT_ID: string
  CF_ACCESS_CLIENT_SECRET: string
  CDN_PUBLIC_BASE_URL: string
  CF_ZONE_ID: string
  CF_API_TOKEN: string
  EMAIL: EmailBinding
  MAIL_FROM: string
  ASSETS: Fetcher
}

// ─── Context variables set by middleware ──────────────────────────────────────
export type Variables = {
  user: User
  apiToken?: ApiToken   // set when authenticated via api_tokens table (v1 / MCP)
}

const app = new Hono<{ Bindings: Env; Variables: Variables }>()

// ─── Global middleware ────────────────────────────────────────────────────────
app.use('*', cors({
  origin: '*',
  allowHeaders: ['Authorization', 'Content-Type'],
  allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
}))

// Baseline security response headers — applied to every response.
// - X-Content-Type-Options stops browsers from re-sniffing a stored file's
//   bytes into a more dangerous type than the one we declare (defense-in-depth
//   alongside the inline-render allow-list on attachment/drive downloads).
// - Referrer-Policy prevents presigned download URLs (which carry a signed
//   token in the query string) from leaking via the Referer header if a page
//   rendering/linking to one navigates to or fetches a third-party origin.
// - X-Frame-Options blocks this app from being framed/clickjacked elsewhere.
// - Content-Security-Policy (report-only) — the client is a hand-written,
//   inline-script SPA (Tailwind CDN + inline onclick handlers + inline
//   <script> blocks per app file, no build step — see AGENTS.md), so a
//   strict CSP would break every page today. This policy allows those
//   existing patterns (script/style 'unsafe-inline', Tailwind CDN, Google
//   Fonts, arbitrary bookmark favicon/preview images) while still locking
//   down connect-src/object-src/base-uri/form-action/frame-ancestors — the
//   directives that matter most for containing an XSS payload (session
//   token lives in localStorage/cookie, readable by JS — see Phase 3 &
//   session-token audit docs). Report-Only for now: logs violations to the
//   browser console without blocking anything, so we can verify all client
//   pages are unaffected before switching to enforcing mode.

const CSP_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://cdn.tailwindcss.com https://cdn.jsdelivr.net https://static.cloudflareinsights.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://maxcdn.bootstrapcdn.com",
  "font-src 'self' https://fonts.gstatic.com https://maxcdn.bootstrapcdn.com",
  "img-src 'self' https: data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')

app.use('*', async (c, next) => {
  await next()
  c.header('X-Content-Type-Options', 'nosniff')
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin')
  c.header('X-Frame-Options', 'DENY')
  c.header('Content-Security-Policy-Report-Only', CSP_POLICY)
})

// ─── blog.d11cloud.com isolation ──────────────────────────────────────────────
// blog.d11cloud.com (and localtinkerer.com, theanalogpixel.com, an alias pointed at the same blog)
// are public-facing domains dedicated to the blog. All blog routes already
// live at /blog, /api/blog*, and /rss.xml (shared with d11.me), so no route
// changes are needed there — this just blocks every other route (auth,
// bookmark app, notes, drive, admin, etc.) from being reachable on these
// hosts, and sends bare "/" to "/blog".
const BLOG_HOSTS = new Set(['blog.d11cloud.com', 'localtinkerer.com', 'www.localtinkerer.com', 'theanalogpixel.com', 'www.theanalogpixel.com'])
const BLOG_ALLOWED_PATH = /^\/(blog(\/.*)?|rss\.xml|sitemap\.xml|robots\.txt|api\/blog(\.json|\/.*)?)$/
// Single canonical host for SEO: every other blog alias 301s here (pages/feeds only; /api stays put).
const BLOG_PRIMARY_HOST = 'theanalogpixel.com'
const BLOG_PRIMARY_ORIGIN = `https://${BLOG_PRIMARY_HOST}`

app.use('*', async (c, next) => {
  const host = (c.req.header('host') || '').toLowerCase().split(':')[0]
  if (!BLOG_HOSTS.has(host)) return next()

  const reqUrl = new URL(c.req.url)
  const path = reqUrl.pathname
  if (host !== BLOG_PRIMARY_HOST && (c.req.method === 'GET' || c.req.method === 'HEAD') && !path.startsWith('/api/')) {
    return c.redirect(`${BLOG_PRIMARY_ORIGIN}${path}${reqUrl.search}`, 301)
  }
  // "/" and "/start" (the logo link, borrowed from the personal site's header) both land on the blog home.
  if (path === '/' || path === '/start' || path === '/s') return c.redirect('/blog', 302)
  if (!BLOG_ALLOWED_PATH.test(path)) return c.notFound()

  return next()
})

// ─── Public routes ────────────────────────────────────────────────────────────

// Auth (register / me)
app.route('/api/auth', authRoutes)

async function handleShortLink(c: Context<{ Bindings: Env; Variables: Variables }>, slug: string, expectedUserId?: number) {
  // Resolve the requesting user from the HttpOnly session cookie (if present) so
  // getBookmarkBySlug can allow owners to visit their own private short links.
  const requestingUser = await resolveOptionalSession(c)
  const requestingUserId = requestingUser?.id

  const bookmark = await getBookmarkBySlug(c.env.DB, slug, requestingUserId)
  if (!bookmark) return c.notFound()
  if (expectedUserId !== undefined && bookmark.user_id !== expectedUserId) return c.notFound()

  // Private bookmarks are only accessible to the owner (enforced above via
  // getBookmarkBySlug — bots should not get an OG preview for private links)
  if (!bookmark.is_public && requestingUserId !== bookmark.user_id) return c.notFound()

  // Fire-and-forget analytics
  c.executionCtx.waitUntil(
    recordClick(
      c.env.DB,
      bookmark.id,
      c.req.header('Referer') ?? null,
      c.req.header('User-Agent') ?? null,
    ),
  )

  const ua = c.req.header('User-Agent') ?? ''
  const isBot = /bot|crawler|spider|slack|discord|twitter|facebook|whatsapp|telegram|preview|unfurl/i.test(ua)

  if (isBot) {
    const title = bookmark.title ?? bookmark.url
    const description = bookmark.short_description ?? `Shared via d11.me/go/${slug}`
    return c.html(`<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>${escHtml(title)}</title>
  <meta property="og:title" content="${escHtml(title)}">
  <meta property="og:description" content="${escHtml(description)}">
  <meta property="og:url" content="https://d11.me/go/${escHtml(slug)}">
  ${bookmark.favicon_url ? `<link rel="icon" href="${escHtml(bookmark.favicon_url)}">` : ''}
  <meta name="twitter:card" content="summary">
  <meta http-equiv="refresh" content="0;url=${escHtml(bookmark.url)}">
</head>
<body></body>
</html>`)
  }

  return c.redirect(bookmark.url, 302)
}

/**
 * GET /go/:slug
 * Primary short-link redirect: d11.me/go/stephen
 *
 * - Bots get an OG-preview HTML page.
 * - Humans get a 302 redirect.
 * - Private links return 404 to unauthenticated visitors.
 */
app.get('/go/:slug', async (c) => {
  return handleShortLink(c, c.req.param('slug'))
})

/**
 * GET /l/:prefix/:slug  (legacy namespaced route — kept for backward compatibility)
 */
app.get('/l/:prefix/:slug', async (c) => {
  const { prefix, slug } = c.req.param()
  const user = await getUserBySlugPrefix(c.env.DB, prefix)
  if (!user) return c.notFound()
  return handleShortLink(c, slug, user.id)
})

/**
 * GET /l/:slug  (legacy flat route — kept for backward compatibility)
 */
app.get('/l/:slug', async (c) => {
  return handleShortLink(c, c.req.param('slug'))
})

// ─── Authenticated API routes ─────────────────────────────────────────────────
app.use('/api/bookmarks/*', authMiddleware)
app.use('/api/chat/*', authMiddleware)
app.use('/api/notes/*', authMiddleware)
app.use('/api/health/*', authMiddleware)
app.use('/api/food/*', authMiddleware)

app.route('/api/bookmarks', bookmarkRoutes)
app.route('/api/chat', chatRoutes)
app.route('/api/notes', notesRoutes)
app.route('/api/drive', driveRoutes)
app.route('/api/health', healthRoutes)
app.route('/api/food', foodRoutes)
app.route('/api/admin/cdn', cdnRoutes)
app.route('/api/v1/settings', settingsRoutes)
app.route('/api/notifications', notificationsRoutes)
app.route('/api', blogRoutes)

// Convenience top-level aliases
app.get('/api/tags', authMiddleware, async (c) => {
  return c.redirect('/api/bookmarks/tags/all')
})
app.get('/api/check-slug', authMiddleware, async (c) => {
  const q = c.req.query('q')
  return c.redirect(`/api/bookmarks/check-slug/availability${q ? `?q=${encodeURIComponent(q)}` : ''}`)
})
app.get('/api/check-url', authMiddleware, async (c) => {
  const url = c.req.query('url')
  return c.redirect(`/api/bookmarks/check-url${url ? `?url=${encodeURIComponent(url)}` : ''}`)
})
app.get('/api/preview', authMiddleware, async (c) => {
  const url = c.req.query('url')
  return c.redirect(`/api/bookmarks/preview/fetch${url ? `?url=${encodeURIComponent(url)}` : ''}`)
})

// ─── v1 public API ────────────────────────────────────────────────────────────
// Data endpoints use apiTokenMiddleware (accepts named API tokens or session token).
// Token management uses authMiddleware (session token only — prevents a token from minting tokens).
app.use('/api/v1/posts', apiTokenMiddleware)
app.use('/api/v1/posts/*', apiTokenMiddleware)
app.use('/api/v1/tags', apiTokenMiddleware)
app.use('/api/v1/rss/*', apiTokenMiddleware)
app.use('/api/v1/tokens', authMiddleware)
app.use('/api/v1/tokens/*', authMiddleware)

app.route('/api/v1', v1Routes)

// ─── AI Enrichment — real-time suggestions for new bookmarks ──────────────────────
// Authenticated via session token. Returns suggestions only — does NOT write to DB.
app.post('/api/ai/enrich', authMiddleware, async (c) => {
  let body: { url?: string; title?: string; short_description?: string; selected_text?: string }
  try { body = await c.req.json() } catch { return c.json({ error: 'Invalid JSON' }, 400) }

  const { url = '', title = '', short_description = '', selected_text = '' } = body
  if (!url && !title) return c.json({ ai_summary: null, ai_tags: [] })

  const model = c.env.AI_BOOKMARK_MODEL || '@cf/google/gemma-4-26b-a4b-it'
  const snippet = (selected_text || short_description).slice(0, 300)

  const messages = [{
    role: 'user' as const,
    content: `You are a bookmark tagger. Given this webpage:\nTitle: ${title}\nURL: ${url}\nText: ${snippet}\n\nReturn only valid JSON with no markdown:\n{"summary":"one sentence, max 160 chars","tags":["tag1","tag2","tag3"]}\n\nTags: lowercase, 1-2 words, topical, max 5.`,
  }]

  try {
    type AiResult = { response?: string }
    const result = await Promise.race([
      c.env.AI.run(model, { messages, max_tokens: 512 }) as Promise<AiResult>,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 4000)),
    ])
    const raw = (result as AiResult).response ?? ''
    let parsed: { summary?: unknown; tags?: unknown } = {}
    try { parsed = JSON.parse(raw) } catch {
      const m = raw.match(/\{[\s\S]*?\}/)
      if (m) try { parsed = JSON.parse(m[0]) } catch { /* discard */ }
    }
    return c.json({
      ai_summary: typeof parsed.summary === 'string' ? parsed.summary.slice(0, 160) : null,
      ai_tags: Array.isArray(parsed.tags)
        ? parsed.tags.filter((t): t is string => typeof t === 'string').slice(0, 5)
        : [],
    })
  } catch {
    return c.json({ ai_summary: null, ai_tags: [] })
  }
})

// ─── AI Daemon API ────────────────────────────────────────────────────────────
// Minimal request tracing for AI daemon endpoints.
// - Logs all 5xx responses.
// - Logs all responses when caller sets: x-lumin-debug: 1
app.use('/api/ai/*', async (c, next) => {
  const start = Date.now()
  await next()
  const durationMs = Date.now() - start
  const shouldLog = c.res.status >= 500 || c.req.header('x-lumin-debug') === '1'
  if (!shouldLog) return

  const path = new URL(c.req.url).pathname
  const source = c.req.query('source') ?? ''
  console.log(`[ai-api] ${c.req.method} ${path} status=${c.res.status} source=${source} duration_ms=${durationMs}`)
})

// Signed file download endpoint for AI daemon processing.
// Token-auth only; does not require API token middleware.
app.get('/api/ai/files/download', async (c) => {
  const token = c.req.query('t')?.trim() ?? ''
  if (!token) return c.json({ error: 'Unauthorized' }, 401)
  if (!c.env.ATTACHMENTS) return c.json({ error: 'Attachments storage is not configured' }, 500)

  const tokenSecret = getTokenSecret(c.env.TOKEN_SECRET)
  if (!tokenSecret) return c.json({ error: 'Attachment signing is not configured' }, 500)

  const parsed = await verifyAttachmentDownloadToken(tokenSecret, token)
  if (!parsed) return c.json({ error: 'Unauthorized' }, 401)

  const attachment = await c.env.DB
    .prepare(`SELECT filename, content_type, size, url FROM attachments WHERE owner_user_id = ? AND attachment_slug = ? AND deleted_at IS NULL LIMIT 1`)
    .bind(parsed.ownerUserId, parsed.attachmentSlug)
    .first<{ filename: string; content_type: string; size: number; url: string }>()

  if (!attachment) return c.json({ error: 'File not found' }, 404)

  const object = await c.env.ATTACHMENTS.get(attachment.url)
  if (!object || !object.body) return c.json({ error: 'Attachment payload missing' }, 404)

  const safeFilename = (attachment.filename || 'download').replace(/"/g, '')
  c.header('Content-Type', attachment.content_type || 'application/octet-stream')
  c.header('Content-Length', String(attachment.size ?? 0))
  c.header('Content-Disposition', `attachment; filename="${safeFilename}"`)
  c.header('Cache-Control', 'no-store')
  return c.body(object.body)
})

// Requires a named API token with one or more ai:process:* scopes.
// Legacy scope 'ai:process' is accepted and grants access to RSS, bookmarks, and files.
app.use('/api/ai/*', apiTokenMiddleware)

function parseAiAllowed(scopesJson: string): { rss: boolean; bookmarks: boolean; files: boolean } {
  let scopes: string[] = []
  try { scopes = JSON.parse(scopesJson) } catch { /* leave empty */ }
  const legacy = scopes.includes('ai:process')
  return {
    rss: legacy || scopes.includes('ai:process:rss'),
    bookmarks: legacy || scopes.includes('ai:process:bookmarks'),
    files: legacy || scopes.includes('ai:process:files'),
  }
}

// GET /api/ai/queue — return a batch of unprocessed items (RSS, bookmarks, and/or files)
//   ?source=rss|bookmarks|file|all  (default: all, limited by token scopes)
//   &limit=1-50                (default: 20)
//   &offset=0                  (for paging)
//   &force=true                (include already-processed items)
app.get('/api/ai/queue', async (c) => {
  const apiToken = c.var.apiToken
  if (!apiToken) return c.json({ error: 'Forbidden', hint: 'Named API token with ai:process scope required' }, 403)

  const allowed = parseAiAllowed(apiToken.scopes)
  if (!allowed.rss && !allowed.bookmarks && !allowed.files) {
    return c.json({ error: 'Forbidden', hint: 'Token missing ai:process:rss, ai:process:bookmarks, or ai:process:files scope' }, 403)
  }

  const limitParam = parseInt(c.req.query('limit') ?? '20', 10)
  const offsetParam = parseInt(c.req.query('offset') ?? '0', 10)
  const limit = Math.min(Math.max(isNaN(limitParam) ? 20 : limitParam, 1), 50)
  const offset = Math.max(isNaN(offsetParam) ? 0 : offsetParam, 0)
  const force = c.req.query('force') === 'true'

  const requestedSource = c.req.query('source') ?? 'all'
  if (!['rss', 'bookmarks', 'file', 'all'].includes(requestedSource)) {
    return c.json({ error: "source must be 'rss', 'bookmarks', 'file', or 'all'" }, 400)
  }

  const includeRss = allowed.rss && (requestedSource === 'rss' || requestedSource === 'all')
  const includeBookmarks = allowed.bookmarks && (requestedSource === 'bookmarks' || requestedSource === 'all')
  let includeFiles = allowed.files && (requestedSource === 'file' || requestedSource === 'all')

  const tokenSecret = includeFiles ? getTokenSecret(c.env.TOKEN_SECRET) : null
  if (includeFiles && !tokenSecret) {
    if (requestedSource === 'file') {
      return c.json({ error: 'Attachment signing is not configured', hint: 'Set TOKEN_SECRET to enable file_path signing' }, 500)
    }
    // Degrade gracefully for source=all when file signing is not configured.
    includeFiles = false
  }

  const now = new Date().toISOString()
  const fetchWindow = limit + offset
  const notProcessedRss = force ? '' : 'AND r.ai_processed_at IS NULL'
  const notProcessedBm = force ? '' : 'AND b.ai_processed_at IS NULL'

  const rssResultPromise = includeRss
    ? c.env.DB.prepare(`
      SELECT 'rss' AS source, r.id, r.url, r.title, r.summary AS body, r.tag_list,
             r.published_at AS created_at, json_object('feed_name', f.name) AS context
        FROM rss_items r
        JOIN rss_feeds f ON f.id = r.feed_id
       WHERE r.expires_at > ? ${notProcessedRss}
       ORDER BY r.published_at ASC
       LIMIT ?
    `).bind(now, fetchWindow).all<{ source: 'rss'; id: number; url: string; title: string | null; body: string | null; tag_list: string; created_at: string; context: string }>()
    : Promise.resolve({ results: [] as { source: 'rss'; id: number; url: string; title: string | null; body: string | null; tag_list: string; created_at: string; context: string }[] })

  const bookmarksResultPromise = includeBookmarks
    ? c.env.DB.prepare(`
      SELECT 'bookmark' AS source, b.id, b.url, b.title, b.short_description AS body, b.tag_list,
             b.created_at, json_object('user_id', b.user_id) AS context
        FROM bookmarks b
        JOIN users u ON u.id = b.user_id
       WHERE b.is_archived = 0
         AND (b.is_public = 1 OR u.ai_allow_private = 1)
         ${notProcessedBm}
       ORDER BY b.created_at ASC
       LIMIT ?
    `).bind(fetchWindow).all<{ source: 'bookmark'; id: number; url: string; title: string | null; body: string | null; tag_list: string; created_at: string; context: string }>()
    : Promise.resolve({ results: [] as { source: 'bookmark'; id: number; url: string; title: string | null; body: string | null; tag_list: string; created_at: string; context: string }[] })

  const fileNotProcessed = force ? '' : 'AND a.ai_processed_at IS NULL'
  const filesResultPromise = includeFiles
    ? c.env.DB.prepare(`
      SELECT 'file' AS source,
             a.attachment_slug AS file_id,
             a.filename AS file_name,
             a.content_type AS file_type,
             a.size AS file_size,
             a.tag_list,
             a.summary,
             a.created_at,
             json_object('owner_user_id', a.owner_user_id, 'attachment_id', a.attachment_id) AS context
        FROM attachments a
       WHERE a.deleted_at IS NULL
         ${fileNotProcessed}
       ORDER BY a.created_at ASC
       LIMIT ?
    `).bind(fetchWindow).all<{ source: 'file'; file_id: string; file_name: string; file_type: string; file_size: number; tag_list: string; summary: string; created_at: string; context: string }>()
    : Promise.resolve({ results: [] as { source: 'file'; file_id: string; file_name: string; file_type: string; file_size: number; tag_list: string; summary: string; created_at: string; context: string }[] })

  const rssCountPromise = includeRss
    ? c.env.DB.prepare(`SELECT COUNT(*) AS cnt FROM rss_items r WHERE r.expires_at > ? ${notProcessedRss}`).bind(now).first<{ cnt: number }>()
    : Promise.resolve({ cnt: 0 })

  const bmCountPromise = includeBookmarks
    ? c.env.DB.prepare(`SELECT COUNT(*) AS cnt FROM bookmarks b JOIN users u ON u.id = b.user_id WHERE b.is_archived = 0 AND (b.is_public = 1 OR u.ai_allow_private = 1) ${notProcessedBm}`).first<{ cnt: number }>()
    : Promise.resolve({ cnt: 0 })

  const fileCountPromise = includeFiles
    ? c.env.DB.prepare(`SELECT COUNT(*) AS cnt FROM attachments a WHERE a.deleted_at IS NULL ${fileNotProcessed}`).first<{ cnt: number }>()
    : Promise.resolve({ cnt: 0 })

  try {
    const [rssResult, bookmarksResult, filesResult, rssCountRaw, bmCountRaw, fileCountRaw] = await Promise.all([
      rssResultPromise,
      bookmarksResultPromise,
      filesResultPromise,
      rssCountPromise,
      bmCountPromise,
      fileCountPromise,
    ])

    const baseItems = [...rssResult.results, ...bookmarksResult.results].map(row => {
      let tags: string[] = []
      try { tags = [...new Set((JSON.parse(row.tag_list || '[]') as string[]).map(t => t.split(':')[0].toLowerCase()))] } catch { /* leave empty */ }
      let context: Record<string, unknown> = {}
      try { context = JSON.parse(row.context || '{}') } catch { /* leave empty */ }
      return { source: row.source, id: row.id, url: row.url, title: row.title, body: row.body, tags, created_at: row.created_at, context } as const
    })

    const fileItems = await Promise.all(filesResult.results.map(async row => {
      let tags: string[] = []
      try { tags = [...new Set((JSON.parse(row.tag_list || '[]') as string[]).map(t => t.split(':')[0].toLowerCase()))] } catch { /* leave empty */ }
      let context: Record<string, unknown> = {}
      try { context = JSON.parse(row.context || '{}') } catch { /* leave empty */ }

      const ownerUserId = typeof context.owner_user_id === 'number' ? context.owner_user_id : Number(context.owner_user_id)
      if (!Number.isInteger(ownerUserId) || ownerUserId < 1) throw new Error('Invalid attachment owner in file queue row')

      const signed = await createAttachmentDownloadToken(tokenSecret!, ownerUserId, row.file_id)
      const fileUrl = new URL('/api/ai/files/download', c.req.url)
      fileUrl.searchParams.set('t', signed.token)

      return {
        source: 'file' as const,
        file_id: row.file_id,
        file_name: row.file_name,
        file_type: row.file_type,
        file_size: row.file_size,
        file_path: fileUrl.toString(),
        tags,
        summary: row.summary,
        created_at: row.created_at,
        context,
      }
    }))

    const items = [...baseItems, ...fileItems]
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
      .slice(offset, offset + limit)

    const rssTotal = rssCountRaw?.cnt ?? 0
    const bmTotal = bmCountRaw?.cnt ?? 0
    const fileTotal = fileCountRaw?.cnt ?? 0

    return c.json({
      items,
      count: items.length,
      total_pending: rssTotal + bmTotal + fileTotal,
      source_breakdown: { rss: rssTotal, bookmarks: bmTotal, file: fileTotal },
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Queue query failed'
    console.error(`[ai-api] queue build failed: ${message}`)
    return c.json({ error: 'Failed to build AI queue', hint: message }, 500)
  }
})

// PATCH /api/ai/items — write AI tags + summary back for a batch of items
//   Body:
//   - [{ source: "rss"|"bookmark", id, ai_tags?, ai_summary? }, ...]
//   - [{ source: "file", file_id, ai_tags?, ai_summary? }, ...]
//   source is required; routes writes to rss_items, bookmarks, or attachments accordingly.
//   Token must hold the matching ai:process:rss / ai:process:bookmarks / ai:process:files scope.
app.patch('/api/ai/items', async (c) => {
  const apiToken = c.var.apiToken
  if (!apiToken) return c.json({ error: 'Forbidden', hint: 'Named API token with ai:process scope required' }, 403)

  const allowed = parseAiAllowed(apiToken.scopes)
  if (!allowed.rss && !allowed.bookmarks && !allowed.files) {
    return c.json({ error: 'Forbidden', hint: 'Token missing ai:process:rss, ai:process:bookmarks, or ai:process:files scope' }, 403)
  }

  let body: unknown
  try { body = await c.req.json() } catch { return c.json({ error: 'Invalid JSON body' }, 400) }
  if (!Array.isArray(body) || body.length === 0) return c.json({ error: 'Body must be a non-empty array' }, 400)
  if (body.length > 50) return c.json({ error: 'Batch too large — max 50 items' }, 400)

  type AiItem = { source: 'rss' | 'bookmark'; id: number; ai_tags?: string[]; ai_summary?: string } | { source: 'file'; file_id: string; ai_tags?: string[]; ai_summary?: string }
  const items: AiItem[] = []

  for (const entry of body) {
    if (typeof entry !== 'object' || entry === null) return c.json({ error: 'Each item must be an object' }, 400)
    const { source, id, file_id, ai_tags, ai_summary } = entry as Record<string, unknown>
    if (source !== 'rss' && source !== 'bookmark' && source !== 'file') return c.json({ error: "Each item must have source 'rss', 'bookmark', or 'file'" }, 400)
    if (source === 'rss' && !allowed.rss) return c.json({ error: 'Token lacks ai:process:rss scope' }, 403)
    if (source === 'bookmark' && !allowed.bookmarks) return c.json({ error: 'Token lacks ai:process:bookmarks scope' }, 403)
    if (source === 'file' && !allowed.files) return c.json({ error: 'Token lacks ai:process:files scope' }, 403)
    if (ai_tags !== undefined && !Array.isArray(ai_tags)) return c.json({ error: 'ai_tags must be an array' }, 400)
    if (ai_summary !== undefined && typeof ai_summary !== 'string') return c.json({ error: 'ai_summary must be a string' }, 400)
    if (typeof ai_summary === 'string' && ai_summary.length > 2000) return c.json({ error: 'ai_summary too long (max 2000 chars)' }, 400)
    if (source === 'file') {
      if (typeof file_id !== 'string' || !file_id.trim()) return c.json({ error: "File items must include a non-empty string file_id" }, 400)
      items.push({ source: 'file', file_id: file_id.trim(), ai_tags: ai_tags as string[] | undefined, ai_summary: ai_summary as string | undefined })
      continue
    }

    if (typeof id !== 'number' || !Number.isInteger(id) || id < 1) return c.json({ error: 'Each rss/bookmark item must have a positive integer id' }, 400)
    items.push({ source: source as 'rss' | 'bookmark', id, ai_tags: ai_tags as string[] | undefined, ai_summary: ai_summary as string | undefined })
  }

  const now = new Date().toISOString()
  let updated = 0
  const unmatched: Array<{ source: 'rss' | 'bookmark' | 'file'; id?: number; file_id?: string }> = []

  for (const item of items) {
    if (item.source === 'file') {
      const nextAiTags = item.ai_tags !== undefined ? JSON.stringify(item.ai_tags) : '[]'
      const nextAiSummary = item.ai_summary ?? ''
      const result = await c.env.DB.prepare(
        'UPDATE attachments SET ai_tags = ?, ai_summary = ?, ai_processed_at = ? WHERE attachment_slug = ? AND deleted_at IS NULL'
      ).bind(
        nextAiTags,
        nextAiSummary,
        now,
        item.file_id
      ).run()

      if ((result.meta?.changes ?? 0) > 0) updated += 1
      else unmatched.push({ source: 'file', file_id: item.file_id })
      continue
    }

    const table = item.source === 'rss' ? 'rss_items' : 'bookmarks'
    const result = await c.env.DB.prepare(
      `UPDATE ${table} SET ai_tags = ?, ai_summary = ?, ai_processed_at = ? WHERE id = ?`
    ).bind(
      item.ai_tags !== undefined ? JSON.stringify(item.ai_tags) : null,
      item.ai_summary ?? null,
      now,
      item.id
    ).run()

    if ((result.meta?.changes ?? 0) > 0) updated += 1
    else unmatched.push({ source: item.source, id: item.id })
  }

  return c.json({
    updated,
    requested: items.length,
    unmatched,
  })
})

// ─── Full-Text Fetch API ─────────────────────────────────────────────────────
// Two endpoints mirroring the /api/ai/* pattern.
// Required token scope: fulltext:process

app.use('/api/ft/*', apiTokenMiddleware)

function hasFtScope(scopesJson: string): boolean {
  let scopes: string[] = []
  try { scopes = JSON.parse(scopesJson) } catch { /* leave empty */ }
  return scopes.includes('*') || scopes.includes('fulltext:process')
}

// GET /api/ft/queue — return a batch of bookmarks that need full-text fetching
//   Skips fetch_failed unless ?force=true
//   ?limit=1-50 (default 20), ?offset=0, ?force=true
app.get('/api/ft/queue', async (c) => {
  const apiToken = c.var.apiToken
  if (!apiToken) return c.json({ error: 'Forbidden', hint: 'Named API token with fulltext:process scope required' }, 403)
  if (!hasFtScope(apiToken.scopes)) return c.json({ error: 'Forbidden', hint: 'Token missing fulltext:process scope' }, 403)

  const limitParam = parseInt(c.req.query('limit') ?? '20', 10)
  const offsetParam = parseInt(c.req.query('offset') ?? '0', 10)
  const limit = Math.min(Math.max(isNaN(limitParam) ? 20 : limitParam, 1), 50)
  const offset = Math.max(isNaN(offsetParam) ? 0 : offsetParam, 0)
  const force = c.req.query('force') === 'true'

  const notFetched = force
    ? 'AND b.full_text IS NULL'
    : "AND b.full_text IS NULL AND (b.full_text_status IS NULL OR b.full_text_status != 'fetch_failed')"

  const [itemsResult, countResult] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT b.id, b.url, b.title
         FROM bookmarks b
         JOIN users u ON u.id = b.user_id
        WHERE b.is_archived = 0
          AND (b.is_public = 1 OR u.ai_allow_private = 1)
          ${notFetched}
          AND b.created_at >= '2023-01-01'
        ORDER BY b.created_at DESC
        LIMIT ? OFFSET ?`
    ).bind(limit, offset),
    c.env.DB.prepare(
      `SELECT COUNT(*) AS cnt
         FROM bookmarks b
         JOIN users u ON u.id = b.user_id
        WHERE b.is_archived = 0
          AND (b.is_public = 1 OR u.ai_allow_private = 1)
          ${notFetched}
          AND b.created_at >= '2023-01-01'`
    ),
  ])

  type FtRow = { id: number; url: string; title: string | null }
  const items = itemsResult.results as FtRow[]
  const total_pending = (countResult.results[0] as { cnt: number } | undefined)?.cnt ?? 0

  return c.json({ items, count: items.length, total_pending })
})

const FT_MAX_CHARS = 50_000

// PATCH /api/ft/items — write full-text fetch results back for a batch of bookmarks
//   Body: [{ id, full_text?, status }]
//   status: 'completed' | 'fetch_failed'
app.patch('/api/ft/items', async (c) => {
  const apiToken = c.var.apiToken
  if (!apiToken) return c.json({ error: 'Forbidden', hint: 'Named API token with fulltext:process scope required' }, 403)
  if (!hasFtScope(apiToken.scopes)) return c.json({ error: 'Forbidden', hint: 'Token missing fulltext:process scope' }, 403)

  let body: unknown
  try { body = await c.req.json() } catch { return c.json({ error: 'Invalid JSON body' }, 400) }
  if (!Array.isArray(body) || body.length === 0) return c.json({ error: 'Body must be a non-empty array' }, 400)
  if (body.length > 50) return c.json({ error: 'Batch too large — max 50 items' }, 400)

  type FtItem = { id: number; full_text?: string; status: 'completed' | 'fetch_failed' }
  const items: FtItem[] = []

  for (const entry of body) {
    if (typeof entry !== 'object' || entry === null) return c.json({ error: 'Each item must be an object' }, 400)
    const { id, full_text, status } = entry as Record<string, unknown>
    if (typeof id !== 'number' || !Number.isInteger(id) || id < 1) return c.json({ error: 'Each item must have a positive integer id' }, 400)
    if (status !== 'completed' && status !== 'fetch_failed') return c.json({ error: "status must be 'completed' or 'fetch_failed'" }, 400)
    if (full_text !== undefined && typeof full_text !== 'string') return c.json({ error: 'full_text must be a string' }, 400)
    if (status === 'completed' && !full_text) return c.json({ error: "full_text is required when status is 'completed'" }, 400)
    const text = typeof full_text === 'string' ? full_text.slice(0, FT_MAX_CHARS) : null
    items.push({ id, full_text: text ?? undefined, status: status as 'completed' | 'fetch_failed' })
  }

  const now = new Date().toISOString()
  const stmts = items.map(item =>
    c.env.DB.prepare(
      `UPDATE bookmarks
          SET full_text = ?, full_text_status = ?, full_text_processed_at = ?
        WHERE id = ?`
    ).bind(item.full_text ?? null, item.status, now, item.id)
  )

  await c.env.DB.batch(stmts)
  return c.json({ updated: items.length })
})

// ─── Synthesis Digest API ────────────────────────────────────────────────────
// Two endpoints mirroring the /api/ai/* pattern.
// Required token scope: synthesis:process

app.use('/api/synthesis/*', apiTokenMiddleware)

function hasSynthesisScope(scopesJson: string): boolean {
  let scopes: string[] = []
  try { scopes = JSON.parse(scopesJson) } catch { /* leave empty */ }
  return scopes.includes('*') || scopes.includes('synthesis:process')
}

// GET /api/synthesis/queue — return a batch of bookmarks ready for synthesis
//   Requires full_text_status = 'completed' and no existing ai_synthesis (unless ?force=true)
//   ?limit=1-50 (default 20), ?offset=0, ?force=true
app.get('/api/synthesis/queue', async (c) => {
  const apiToken = c.var.apiToken
  if (!apiToken) return c.json({ error: 'Forbidden', hint: 'Named API token with synthesis:process scope required' }, 403)
  if (!hasSynthesisScope(apiToken.scopes)) return c.json({ error: 'Forbidden', hint: 'Token missing synthesis:process scope' }, 403)

  const limitParam = parseInt(c.req.query('limit') ?? '20', 10)
  const offsetParam = parseInt(c.req.query('offset') ?? '0', 10)
  const limit = Math.min(Math.max(isNaN(limitParam) ? 20 : limitParam, 1), 50)
  const offset = Math.max(isNaN(offsetParam) ? 0 : offsetParam, 0)
  const force = c.req.query('force') === 'true'

  const notProcessed = force ? '' : 'AND b.ai_synthesis IS NULL'

  const [itemsResult, countResult] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT b.id, b.title, b.url, b.full_text
         FROM bookmarks b
         JOIN users u ON u.id = b.user_id
        WHERE b.is_archived = 0
          AND (b.is_public = 1 OR u.ai_allow_private = 1)
          AND b.full_text_status = 'completed'
          ${notProcessed}
        ORDER BY b.created_at DESC
        LIMIT ? OFFSET ?`
    ).bind(limit, offset),
    c.env.DB.prepare(
      `SELECT COUNT(*) AS cnt
         FROM bookmarks b
         JOIN users u ON u.id = b.user_id
        WHERE b.is_archived = 0
          AND (b.is_public = 1 OR u.ai_allow_private = 1)
          AND b.full_text_status = 'completed'
          ${notProcessed}`
    ),
  ])

  type SynthRow = { id: number; title: string | null; url: string; full_text: string }
  const items = itemsResult.results as SynthRow[]
  const total_pending = (countResult.results[0] as { cnt: number } | undefined)?.cnt ?? 0

  return c.json({ items, count: items.length, total_pending })
})

// PATCH /api/synthesis/items — write synthesis digest results back for a batch of bookmarks
//   Body: [{ id, ai_synthesis }]
app.patch('/api/synthesis/items', async (c) => {
  const apiToken = c.var.apiToken
  if (!apiToken) return c.json({ error: 'Forbidden', hint: 'Named API token with synthesis:process scope required' }, 403)
  if (!hasSynthesisScope(apiToken.scopes)) return c.json({ error: 'Forbidden', hint: 'Token missing synthesis:process scope' }, 403)

  let body: unknown
  try { body = await c.req.json() } catch { return c.json({ error: 'Invalid JSON body' }, 400) }
  if (!Array.isArray(body) || body.length === 0) return c.json({ error: 'Body must be a non-empty array' }, 400)
  if (body.length > 50) return c.json({ error: 'Batch too large — max 50 items' }, 400)

  type SynthItem = { id: number; ai_synthesis: string }
  const items: SynthItem[] = []

  for (const entry of body) {
    if (typeof entry !== 'object' || entry === null) return c.json({ error: 'Each item must be an object' }, 400)
    const { id, ai_synthesis } = entry as Record<string, unknown>
    if (typeof id !== 'number' || !Number.isInteger(id) || id < 1) return c.json({ error: 'Each item must have a positive integer id' }, 400)
    if (typeof ai_synthesis !== 'string' || ai_synthesis.trim().length === 0) return c.json({ error: 'ai_synthesis must be a non-empty string' }, 400)
    if (ai_synthesis.length > 5000) return c.json({ error: 'ai_synthesis too long (max 5000 chars)' }, 400)
    items.push({ id, ai_synthesis })
  }

  const now = new Date().toISOString()
  const stmts = items.map(item =>
    c.env.DB.prepare(
      `UPDATE bookmarks
          SET ai_synthesis = ?, ai_synthesis_processed_at = ?
        WHERE id = ?`
    ).bind(item.ai_synthesis, now, item.id)
  )

  await c.env.DB.batch(stmts)
  return c.json({ updated: items.length })
})

// ─── Station API: GET /api/v/:dashboardTag ──────────────────────────────────
// Optional auth. Authenticated → owner's own bookmarks. Unauthenticated → public only.
// Bookmarks are grouped by their secondary tags (tags other than dashboardTag).
// Secondary tags may carry a sort order via colon suffix: "AiStation:01".
app.get('/api/v/:dashboardTag', async (c) => {
  const rawTag = c.req.param('dashboardTag').toLowerCase()

  // Only allow safe tag characters
  if (!/^[a-z0-9_-]{1,64}$/.test(rawTag)) {
    return c.json({ error: 'Invalid tag name' }, 400)
  }

  // ?community forces the public-all-users query regardless of auth
  const community = c.req.query('community') !== undefined

  // Optional auth via HttpOnly session cookie (skipped in community mode)
  let userId: number | undefined
  if (!community) {
    const user = await resolveOptionalSession(c)
    userId = user?.id
  }

  // The LIKE pattern safely bound as a parameter — not interpolated into SQL
  const likePattern = `%"${rawTag}"%`

  const result = userId
    ? await c.env.DB.prepare(
      `SELECT id, url, title, short_description, favicon_url, hit_count, is_public, tag_list, ai_summary, ai_tags, created_at
         FROM bookmarks
         WHERE user_id = ? AND is_archived = 0 AND tag_list LIKE ?
         ORDER BY created_at ASC`
    ).bind(userId, likePattern).all()
    : await c.env.DB.prepare(
      `SELECT id, url, title, short_description, favicon_url, hit_count, is_public, tag_list, ai_summary, ai_tags, created_at
         FROM bookmarks
         WHERE is_public = 1 AND is_archived = 0 AND tag_list LIKE ?
         ORDER BY created_at ASC`
    ).bind(likePattern).all()

  // Group bookmarks by secondary tags
  // Each secondary tag can carry a numeric sort order via colon suffix: "AiStation:01"
  type Group = { name: string; order: number; bookmarks: unknown[] }
  const groupMap = new Map<string, Group>()

  for (const row of (result.results as Record<string, unknown>[])) {
    let tags: string[] = []
    try { tags = JSON.parse((row.tag_list as string) || '[]') } catch { /* skip */ }

    // Tags other than the dashboard tag are used as group names
    const secondaryTags = tags.filter(t => t.toLowerCase() !== rawTag)
    const groupTags = secondaryTags.length > 0 ? secondaryTags : ['Misc']

    for (const gTag of groupTags) {
      const colonIdx = gTag.indexOf(':')
      const name = colonIdx >= 0 ? gTag.slice(0, colonIdx) : gTag
      const order = colonIdx >= 0 ? (parseInt(gTag.slice(colonIdx + 1), 10) || 500) : 500

      if (!groupMap.has(name)) groupMap.set(name, { name, order, bookmarks: [] })
      groupMap.get(name)!.bookmarks.push({
        id: row.id,
        url: row.url,
        title: row.title,
        favicon_url: row.favicon_url,
        hit_count: row.hit_count,
        short_description: row.short_description ?? null,
        ai_summary: row.ai_summary ?? null,
        ai_tags: row.ai_tags ?? null,
        created_at: row.created_at,
      })
    }
  }

  const groups = [...groupMap.values()]
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))

  return c.json({ dashboardTag: rawTag, groups, authenticated: !!userId, community: community && !userId })
})

// ─── Explore API: GET /api/e — top tags landing (no tag param) ────────────
app.get('/api/e', async (c) => {
  // ?community forces the public-all-users query regardless of auth
  const community = c.req.query('community') !== undefined

  let userId: number | undefined
  if (!community) {
    const user = await resolveOptionalSession(c)
    userId = user?.id
  }

  // Fetch only tag_list — no need for other columns
  const result = userId
    ? await c.env.DB.prepare(
      `SELECT tag_list FROM bookmarks WHERE user_id = ? AND is_archived = 0`
    ).bind(userId).all()
    : await c.env.DB.prepare(
      `SELECT tag_list FROM bookmarks WHERE is_public = 1 AND is_archived = 0`
    ).all()

  // Tally tag frequency (strip sort-order suffix e.g. "AiStation:01" → "aistation")
  const counts = new Map<string, number>()
  for (const row of (result.results as Record<string, unknown>[])) {
    let tags: string[] = []
    try { tags = JSON.parse((row.tag_list as string) || '[]') } catch { /* skip */ }
    for (const t of tags) {
      const name = t.split(':')[0].toLowerCase()
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
  }

  const top = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 30)
    .map(([tag, count]) => ({ tag, count }))

  return c.json({ tags: top, authenticated: !!userId, community: community && !userId })
})

// ─── Explore API: GET /api/e/:dashboardTag ──────────────────────────────────
// Optional auth. Authenticated → owner's own bookmarks. Unauthenticated → public only.
// Bookmarks are grouped by their secondary tags (tags other than dashboardTag).
// Secondary tags may carry a sort order via colon suffix: "AiStation:01".
app.get('/api/e/:dashboardTag', async (c) => {
  const rawTag = c.req.param('dashboardTag').toLowerCase()

  // Only allow safe tag characters
  if (!/^[a-z0-9_-]{1,64}$/.test(rawTag)) {
    return c.json({ error: 'Invalid tag name' }, 400)
  }

  // ?community forces the public-all-users query regardless of auth
  const community = c.req.query('community') !== undefined

  // Optional auth via HttpOnly session cookie (skipped in community mode)
  let userId: number | undefined
  if (!community) {
    const user = await resolveOptionalSession(c)
    userId = user?.id
  }

  // The LIKE pattern safely bound as a parameter — not interpolated into SQL
  const likePattern = `%"${rawTag}"%`

  const result = userId
    ? await c.env.DB.prepare(
      `SELECT id, url, title, short_description, favicon_url, hit_count, is_public, tag_list, ai_summary, ai_tags, created_at
         FROM bookmarks
         WHERE user_id = ? AND is_archived = 0 AND tag_list LIKE ?
         ORDER BY created_at ASC`
    ).bind(userId, likePattern).all()
    : await c.env.DB.prepare(
      `SELECT id, url, title, short_description, favicon_url, hit_count, is_public, tag_list, ai_summary, ai_tags, created_at
         FROM bookmarks
         WHERE is_public = 1 AND is_archived = 0 AND tag_list LIKE ?
         ORDER BY created_at ASC`
    ).bind(likePattern).all()

  // Group bookmarks by secondary tags
  // Each secondary tag can carry a numeric sort order via colon suffix: "AiStation:01"
  type Group = { name: string; order: number; bookmarks: unknown[] }
  const groupMap = new Map<string, Group>()

  for (const row of (result.results as Record<string, unknown>[])) {
    let tags: string[] = []
    try { tags = JSON.parse((row.tag_list as string) || '[]') } catch { /* skip */ }

    // Tags other than the dashboard tag are used as group names
    const secondaryTags = tags.filter(t => t.toLowerCase() !== rawTag)
    const groupTags = secondaryTags.length > 0 ? secondaryTags : ['Misc']

    for (const gTag of groupTags) {
      const colonIdx = gTag.indexOf(':')
      const name = colonIdx >= 0 ? gTag.slice(0, colonIdx) : gTag
      const order = colonIdx >= 0 ? (parseInt(gTag.slice(colonIdx + 1), 10) || 500) : 500

      if (!groupMap.has(name)) groupMap.set(name, { name, order, bookmarks: [] })
      groupMap.get(name)!.bookmarks.push({
        id: row.id,
        url: row.url,
        title: row.title,
        favicon_url: row.favicon_url,
        hit_count: row.hit_count,
        tag_list: row.tag_list,
        short_description: row.short_description,
        ai_summary: row.ai_summary,
        ai_tags: row.ai_tags,
        created_at: row.created_at,
      })
    }
  }

  const groups = [...groupMap.values()]
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))

  return c.json({ dashboardTag: rawTag, groups, authenticated: !!userId, community: community && !userId })
})

// ─── Homepage API: GET /api/homepage/:bookmarkId ───────────────────────────
// Flat bookmark list for extension clients.
// Optional auth. Authenticated → owner's own bookmarks. Unauthenticated → public only.
// Returns tag_list as an array so clients can group by included tags.
app.get('/api/homepage/:bookmarkId', async (c) => {
  const bookmarkId = c.req.param('bookmarkId').toLowerCase()

  // Only allow safe tag characters
  if (!/^[a-z0-9_-]{1,64}$/.test(bookmarkId)) {
    return c.json({ error: 'Invalid bookmark id' }, 400)
  }

  // ?community forces the public-all-users query regardless of auth
  const community = c.req.query('community') !== undefined

  // Optional auth via HttpOnly session cookie (skipped in community mode)
  let userId: number | undefined
  if (!community) {
    const user = await resolveOptionalSession(c)
    userId = user?.id
  }

  // The LIKE pattern safely bound as a parameter — not interpolated into SQL
  const likePattern = `%"${bookmarkId}"%`

  const result = userId
    ? await c.env.DB.prepare(
      `SELECT id, url, title, short_description, favicon_url, hit_count, is_public, tag_list, ai_summary, ai_tags, created_at
         FROM bookmarks
         WHERE user_id = ? AND is_archived = 0 AND tag_list LIKE ?
         ORDER BY created_at ASC`
    ).bind(userId, likePattern).all()
    : await c.env.DB.prepare(
      `SELECT id, url, title, short_description, favicon_url, hit_count, is_public, tag_list, ai_summary, ai_tags, created_at
         FROM bookmarks
         WHERE is_public = 1 AND is_archived = 0 AND tag_list LIKE ?
         ORDER BY created_at ASC`
    ).bind(likePattern).all()

  type HomepageItem = {
    id: unknown
    url: unknown
    title: unknown
    short_description: unknown
    favicon_url: unknown
    hit_count: unknown
    is_public: unknown
    tag_list: string[]
    ai_summary: unknown
    ai_tags: unknown
    created_at: unknown
  }

  const bookmarks: HomepageItem[] = (result.results as Record<string, unknown>[]).map((row) => {
    let tags: string[] = []
    try {
      const parsed = JSON.parse((row.tag_list as string) || '[]')
      if (Array.isArray(parsed)) {
        tags = parsed.filter((t): t is string => typeof t === 'string')
      }
    } catch {
      // Keep empty tags when tag_list is malformed.
    }

    return {
      id: row.id,
      url: row.url,
      title: row.title,
      short_description: row.short_description,
      favicon_url: row.favicon_url,
      hit_count: row.hit_count,
      is_public: row.is_public,
      tag_list: tags,
      ai_summary: row.ai_summary,
      ai_tags: row.ai_tags,
      created_at: row.created_at,
    }
  })

  return c.json({
    bookmarkId,
    bookmarks,
    count: bookmarks.length,
    authenticated: !!userId,
    community: community && !userId,
  })
})

// ─── Share API: GET /api/share/:handle/:tag ─────────────────────────────────
// Public (optional auth). Gated by an explicit shared_tags row — no row means
// 404 regardless of whether the tag's bookmarks are public or not.
// Owner viewing their own share link → public + private bookmarks with the tag.
// Everyone else (incl. other logged-in users) → public bookmarks only.
app.get('/api/share/:handle/:tag', async (c) => {
  const handle = c.req.param('handle').toLowerCase()
  const rawTag = c.req.param('tag').toLowerCase()

  if (!/^[a-z0-9_-]{1,64}$/.test(rawTag)) {
    return c.json({ error: 'Invalid tag name' }, 400)
  }

  const owner = await getUserBySlugPrefix(c.env.DB, handle)
  if (!owner) return c.json({ error: 'Not found' }, 404)

  const shared = await getSharedTag(c.env.DB, owner.id, rawTag)
  if (!shared) return c.json({ error: 'Not found' }, 404)

  // Optional auth — only used to detect whether the viewer IS the owner
  const viewer = await resolveOptionalSession(c)
  const isOwner = viewer?.id === owner.id

  // The LIKE pattern safely bound as a parameter — not interpolated into SQL
  const likePattern = `%"${rawTag}"%`
  const columns = `id, url, slug, title, short_description, favicon_url, hit_count, is_public,
              tag_list, ai_summary, ai_tags, full_text, full_text_status, created_at`

  const result = isOwner
    ? await c.env.DB.prepare(
      `SELECT ${columns} FROM bookmarks
         WHERE user_id = ? AND is_archived = 0 AND tag_list LIKE ?
         ORDER BY created_at DESC`
    ).bind(owner.id, likePattern).all()
    : await c.env.DB.prepare(
      `SELECT ${columns} FROM bookmarks
         WHERE user_id = ? AND is_archived = 0 AND is_public = 1 AND tag_list LIKE ?
         ORDER BY created_at DESC`
    ).bind(owner.id, likePattern).all()

  // Only tally visits from non-owners — the owner previewing their own link shouldn't inflate it
  if (!isOwner) {
    c.executionCtx.waitUntil(incrementSharedTagViews(c.env.DB, shared.id))
  }

  const parseJsonArray = (raw: unknown): string[] => {
    try {
      const parsed = JSON.parse((raw as string) || '[]')
      return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === 'string') : []
    } catch {
      return []
    }
  }

  const bookmarks = (result.results as Record<string, unknown>[]).map((row) => ({
    id: row.id,
    url: row.url,
    slug: row.slug,
    title: row.title,
    short_description: row.short_description,
    favicon_url: row.favicon_url,
    hit_count: row.hit_count,
    is_public: row.is_public,
    tag_list: parseJsonArray(row.tag_list),
    ai_summary: row.ai_summary,
    ai_tags: parseJsonArray(row.ai_tags),
    full_text: row.full_text,
    full_text_status: row.full_text_status,
    created_at: row.created_at,
  }))

  return c.json({
    handle: owner.slug_prefix,
    tag: rawTag,
    bookmarks,
    count: bookmarks.length,
    authenticated: !!viewer,
    isOwner,
  })
})

// ─── News API: GET /api/n — top tags from active rss_items ──────────────────
app.get('/api/n', async (c) => {
  const result = await c.env.DB.prepare(
    `SELECT tag_list, ai_tags FROM rss_items WHERE expires_at > ?`
  ).bind(new Date().toISOString()).all()

  const counts = new Map<string, number>()
  for (const row of (result.results as { tag_list: string; ai_tags: string | null }[])) {
    let tags: string[] = []
    try { tags = JSON.parse(row.tag_list || '[]') } catch { /* skip */ }
    let aiTags: string[] = []
    try { aiTags = JSON.parse(row.ai_tags || '[]') } catch { /* skip */ }
    for (const t of [...tags, ...aiTags]) {
      const name = t.split(':')[0].toLowerCase()
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
  }

  const top = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 30)
    .map(([tag, count]) => ({ tag, count }))

  return c.json({ tags: top })
})

// ─── News API: GET /api/n/sources — active feeds with live article counts ───
app.get('/api/n/sources', async (c) => {
  const now = new Date().toISOString()
  const result = await c.env.DB.prepare(
    `SELECT f.id, f.name, COUNT(r.id) AS count
       FROM rss_feeds f
       LEFT JOIN rss_items r ON r.feed_id = f.id AND r.expires_at > ?
      WHERE f.is_active = 1
      GROUP BY f.id
      ORDER BY f.name COLLATE NOCASE`
  ).bind(now).all()

  const sources = result.results as { id: number; name: string; count: number }[]
  const total = sources.reduce((sum, s) => sum + s.count, 0)
  return c.json({ sources, total })
})

// Parse & validate an optional ?feed_id= query param, returns null if absent/invalid.
function parseFeedId(c: Parameters<typeof authMiddleware>[0]): number | null {
  const raw = c.req.query('feed_id')
  if (!raw) return null
  const id = Number(raw)
  return Number.isInteger(id) && id > 0 ? id : null
}

// ─── News API: GET /api/n/recent — chronological article feed ────────────────
app.get('/api/n/recent', async (c) => {
  const now = new Date().toISOString()
  const feedId = parseFeedId(c)
  const feedFilter = feedId ? ' AND r.feed_id = ?' : ''
  const itemsBind = feedId ? [now, feedId] : [now]
  const countBind = feedId ? [now, feedId] : [now]

  const [result, countResult] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT r.id, r.url, r.title, r.summary, r.tag_list, r.published_at, r.ai_tags, r.ai_summary,
              f.name AS feed_name
         FROM rss_items r
         JOIN rss_feeds f ON f.id = r.feed_id
        WHERE r.expires_at > ?${feedFilter}
        ORDER BY r.published_at DESC
        LIMIT 200`
    ).bind(...itemsBind),
    c.env.DB.prepare(
      `SELECT COUNT(*) AS total FROM rss_items r WHERE r.expires_at > ?${feedFilter}`
    ).bind(...countBind),
  ])
  const total = (countResult.results[0] as { total: number } | undefined)?.total ?? result.results.length
  return c.json({ items: result.results, total })
})

// ─── News API: GET /api/n/search?q= — FTS across all rss_items ───────────────
app.get('/api/n/search', async (c) => {
  const raw = (c.req.query('q') || '').trim()
  if (!raw) return c.json({ items: [], total: 0 })

  // Build a safe FTS5 query: quote each token so special chars don't break the parser
  const ftsQuery = raw.trim().split(/\s+/)
    .map(t => '"' + t.replace(/"/g, '""') + '"')
    .join(' ')

  const now = new Date().toISOString()
  const feedId = parseFeedId(c)
  const feedFilter = feedId ? ' AND r.feed_id = ?' : ''
  const itemsBind = feedId ? [ftsQuery, now, feedId] : [ftsQuery, now]
  const countBind = feedId ? [ftsQuery, now, feedId] : [ftsQuery, now]

  const [result, countResult] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT r.id, r.url, r.title, r.summary, r.tag_list, r.published_at, r.ai_tags, r.ai_summary,
              f.name AS feed_name
         FROM rss_items_fts fts
         JOIN rss_items r ON r.id = fts.rowid
         JOIN rss_feeds f ON f.id = r.feed_id
        WHERE rss_items_fts MATCH ? AND r.expires_at > ?${feedFilter}
        ORDER BY r.published_at DESC
        LIMIT 100`
    ).bind(...itemsBind),
    c.env.DB.prepare(
      `SELECT COUNT(*) AS total
         FROM rss_items_fts fts
         JOIN rss_items r ON r.id = fts.rowid
        WHERE rss_items_fts MATCH ? AND r.expires_at > ?${feedFilter}`
    ).bind(...countBind),
  ])
  const total = (countResult.results[0] as { total: number } | undefined)?.total ?? result.results.length
  return c.json({ items: result.results, total })
})

// ─── News API: GET /api/n/:tag — items matching tag, grouped by secondary tags
app.get('/api/n/:tag', async (c) => {
  const rawTag = c.req.param('tag').toLowerCase()

  if (!/^[a-z0-9_.-]{1,64}$/.test(rawTag)) {
    return c.json({ error: 'Invalid tag name' }, 400)
  }

  const now = new Date().toISOString()
  const likePattern = `%"${rawTag}"%`

  const result = await c.env.DB.prepare(
    `SELECT r.id, r.url, r.title, r.summary, r.tag_list, r.published_at, r.feed_id,
            r.ai_tags, r.ai_summary,
            f.name AS feed_name
       FROM rss_items r
       JOIN rss_feeds f ON f.id = r.feed_id
      WHERE r.expires_at > ? AND (r.tag_list LIKE ? OR r.ai_tags LIKE ?)
      ORDER BY r.published_at DESC`
  ).bind(now, likePattern, likePattern).all()

  type Group = { name: string; items: unknown[] }
  const groupMap = new Map<string, Group>()

  for (const row of (result.results as Record<string, unknown>[])) {
    let tags: string[] = []
    try { tags = JSON.parse((row.tag_list as string) || '[]') } catch { /* skip */ }
    let aiTags: string[] = []
    try { aiTags = JSON.parse((row.ai_tags as string) || '[]') } catch { /* skip */ }

    // Combine original and AI tags, normalise to base tag (strip colon suffix)
    const allTagNames = [...new Set([
      ...tags.map(t => t.split(':')[0].toLowerCase()),
      ...aiTags.map(t => t.split(':')[0].toLowerCase()),
    ])]

    const secondaryTags = allTagNames.filter(t => t !== rawTag)
    const groupTags = secondaryTags.length > 0 ? secondaryTags : ['misc']

    for (const gTag of groupTags) {
      if (!groupMap.has(gTag)) groupMap.set(gTag, { name: gTag, items: [] })
      groupMap.get(gTag)!.items.push({
        id: row.id,
        url: row.url,
        title: row.title,
        summary: row.summary,
        ai_summary: row.ai_summary,
        ai_tags: row.ai_tags,
        tag_list: row.tag_list,
        published_at: row.published_at,
        feed_name: row.feed_name,
      })
    }
  }

  // Sort groups by item count descending
  const groups = [...groupMap.values()]
    .sort((a, b) => b.items.length - a.items.length)

  return c.json({ tag: rawTag, groups })
})

// ─── Admin API ────────────────────────────────────────────────────────────────
// All admin routes require a valid session + is_admin = 1.

function requireAdmin(c: Parameters<typeof authMiddleware>[0]): Response | null {
  const user = c.var.user as User
  if (!user || user.is_admin !== 1) {
    return c.json({ error: 'Forbidden' }, 403) as Response
  }
  return null
}

// GET /api/admin/stats — site-wide stats for the admin dashboard.
app.get('/api/admin/stats', authMiddleware, async (c) => {
  const deny = requireAdmin(c)
  if (deny) return deny
  const nowMs = Date.now()
  const now = new Date(nowMs).toISOString()
  const dayMs = 24 * 60 * 60_000

  const [bm, users, tokens, feeds, rssItems, bmPublic, bmAi, bm7d, bm30d, topTags, ftCompleted, ftFailed, ftShort, activeUsers] =
    await c.env.DB.batch([
      c.env.DB.prepare('SELECT COUNT(*) AS cnt FROM bookmarks'),
      c.env.DB.prepare('SELECT COUNT(*) AS cnt FROM users'),
      c.env.DB.prepare('SELECT COUNT(*) AS cnt FROM api_tokens'),
      c.env.DB.prepare('SELECT COUNT(*) AS total, SUM(is_active) AS active FROM rss_feeds'),
      c.env.DB.prepare('SELECT COUNT(*) AS cnt FROM rss_items WHERE expires_at > ?').bind(now),
      c.env.DB.prepare('SELECT COUNT(*) AS cnt FROM bookmarks WHERE is_public = 1'),
      c.env.DB.prepare('SELECT COUNT(*) AS cnt FROM bookmarks WHERE ai_processed_at IS NOT NULL'),
      c.env.DB.prepare(`SELECT COUNT(*) AS cnt FROM bookmarks WHERE created_at >= datetime('now','-7 days')`),
      c.env.DB.prepare(`SELECT COUNT(*) AS cnt FROM bookmarks WHERE created_at >= datetime('now','-30 days')`),
      c.env.DB.prepare('SELECT tag_list FROM bookmarks WHERE tag_list != \'[]\''),
      c.env.DB.prepare("SELECT COUNT(*) AS cnt FROM bookmarks WHERE full_text_status = 'completed'"),
      c.env.DB.prepare("SELECT COUNT(*) AS cnt FROM bookmarks WHERE full_text_status = 'fetch_failed'"),
      c.env.DB.prepare("SELECT COUNT(*) AS cnt FROM bookmarks WHERE full_text_status = 'completed' AND length(full_text) < 500"),
      c.env.DB.prepare(
        `SELECT
           COUNT(DISTINCT CASE WHEN last_seen_at >= ? THEN user_id END) AS h24,
           COUNT(DISTINCT CASE WHEN last_seen_at >= ? THEN user_id END) AS d7,
           COUNT(DISTINCT CASE WHEN last_seen_at >= ? THEN user_id END) AS d30,
           COUNT(DISTINCT CASE WHEN last_seen_at >= ? THEN user_id END) AS d90
         FROM sessions`
      ).bind(nowMs - dayMs, nowMs - 7 * dayMs, nowMs - 30 * dayMs, nowMs - 90 * dayMs),
    ])

  // Tally tag frequencies from all bookmarks
  const tagCounts = new Map<string, number>()
  for (const row of (topTags.results as { tag_list: string }[])) {
    let tags: string[] = []
    try { tags = JSON.parse(row.tag_list) } catch { /* skip */ }
    for (const t of tags) {
      const name = t.split(':')[0].toLowerCase()
      tagCounts.set(name, (tagCounts.get(name) ?? 0) + 1)
    }
  }
  const top10Tags = [...tagCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([tag, count]) => ({ tag, count }))

  const bmRow = bm.results[0] as { cnt: number }
  const usrRow = users.results[0] as { cnt: number }
  const tokRow = tokens.results[0] as { cnt: number }
  const feedRow = feeds.results[0] as { total: number; active: number }
  const rssRow = rssItems.results[0] as { cnt: number }
  const pubRow = bmPublic.results[0] as { cnt: number }
  const aiRow = bmAi.results[0] as { cnt: number }
  const w7Row = bm7d.results[0] as { cnt: number }
  const w30Row = bm30d.results[0] as { cnt: number }
  const ftCompletedRow = ftCompleted.results[0] as { cnt: number }
  const ftFailedRow = ftFailed.results[0] as { cnt: number }
  const ftShortRow = ftShort.results[0] as { cnt: number }
  const activeRow = (activeUsers.results[0] as { h24: number; d7: number; d30: number; d90: number } | undefined) ?? {
    h24: 0,
    d7: 0,
    d30: 0,
    d90: 0,
  }

  return c.json({
    bookmarks: {
      total: bmRow.cnt,
      public: pubRow.cnt,
      private: bmRow.cnt - pubRow.cnt,
      ai_processed: aiRow.cnt,
      new_7d: w7Row.cnt,
      new_30d: w30Row.cnt,
      ft_completed: ftCompletedRow.cnt,
      ft_failed: ftFailedRow.cnt,
      ft_short: ftShortRow.cnt,
    },
    users: usrRow.cnt,
    active_users: activeRow,
    api_tokens: tokRow.cnt,
    rss_feeds: { total: feedRow.total, active: feedRow.active },
    rss_items: rssRow.cnt,
    top_tags: top10Tags,
  })
})

// GET /api/admin/last-seen — most recently active users sorted by session last_seen_at (admin only)
app.get('/api/admin/last-seen', authMiddleware, async (c) => {
  const deny = requireAdmin(c)
  if (deny) return deny

  const { results } = await c.env.DB.prepare(
    `SELECT u.id, u.slug_prefix, u.full_name, u.email,
            MAX(s.last_seen_at) AS last_seen_at
     FROM users u
     LEFT JOIN sessions s ON s.user_id = u.id
     GROUP BY u.id
     ORDER BY last_seen_at IS NULL ASC, last_seen_at DESC, u.id ASC`
  ).all<{
    id: number
    slug_prefix: string
    full_name: string | null
    email: string | null
    last_seen_at: number | null
  }>()

  return c.json({ users: results })
})

// GET /api/admin/users — list all users with per-user bookmark stats (admin only)
app.get('/api/admin/users', authMiddleware, async (c) => {
  const deny = requireAdmin(c)
  if (deny) return deny

  const result = await c.env.DB.prepare(
    `SELECT u.id, u.slug_prefix, u.full_name, u.email, u.created_at, u.is_admin, u.ai_allow_private,
            COUNT(b.id)                                                  AS bookmark_total,
            SUM(CASE WHEN b.is_public = 1  THEN 1 ELSE 0 END)           AS bookmark_public,
            SUM(CASE WHEN b.is_public = 0  THEN 1 ELSE 0 END)           AS bookmark_private,
            SUM(CASE WHEN b.ai_processed_at IS NOT NULL THEN 1 ELSE 0 END) AS bookmark_ai,
            MAX(b.created_at)                                            AS last_bookmark_at
       FROM users u
       LEFT JOIN bookmarks b ON b.user_id = u.id AND b.is_archived = 0
       GROUP BY u.id
       ORDER BY bookmark_total DESC`
  ).all()

  return c.json({ users: result.results })
})

// PATCH /api/admin/users/:id — update is_admin and/or ai_allow_private (admin only)
// Body: { is_admin?: boolean, ai_allow_private?: boolean }
// Prevents self-demotion of is_admin.
app.patch('/api/admin/users/:id', authMiddleware, async (c) => {
  const deny = requireAdmin(c)
  if (deny) return deny

  const targetId = parseInt(c.req.param('id') ?? '', 10)
  if (!Number.isInteger(targetId) || targetId < 1) {
    return c.json({ error: 'Invalid user id' }, 400)
  }

  const currentUser = c.var.user as User

  let body: unknown
  try { body = await c.req.json() } catch { return c.json({ error: 'Invalid JSON body' }, 400) }
  if (typeof body !== 'object' || body === null) return c.json({ error: 'Invalid body' }, 400)

  const patch = body as Record<string, unknown>
  const setClauses: string[] = []
  const bindings: (number)[] = []

  if ('is_admin' in patch) {
    if (targetId === currentUser.id) return c.json({ error: 'You cannot change your own admin status' }, 400)
    if (patch.is_admin !== true && patch.is_admin !== false) return c.json({ error: 'is_admin must be true or false' }, 400)
    setClauses.push('is_admin = ?')
    bindings.push(patch.is_admin ? 1 : 0)
  }

  if ('ai_allow_private' in patch) {
    if (patch.ai_allow_private !== true && patch.ai_allow_private !== false) return c.json({ error: 'ai_allow_private must be true or false' }, 400)
    setClauses.push('ai_allow_private = ?')
    bindings.push(patch.ai_allow_private ? 1 : 0)
  }

  if (setClauses.length === 0) return c.json({ error: 'No valid fields to update' }, 400)

  bindings.push(targetId)
  const result = await c.env.DB.prepare(
    `UPDATE users SET ${setClauses.join(', ')} WHERE id = ?`
  ).bind(...bindings).run()

  if (result.meta.changes === 0) return c.json({ error: 'User not found' }, 404)

  return c.json({ ok: true, id: targetId })
})

// DELETE /api/admin/users/:id — delete a user and all their data (admin only)
// Prevents self-delete. Bookmarks cascade via FK.
app.delete('/api/admin/users/:id', authMiddleware, async (c) => {
  const deny = requireAdmin(c)
  if (deny) return deny

  const targetId = parseInt(c.req.param('id') ?? '', 10)
  if (!Number.isInteger(targetId) || targetId < 1) {
    return c.json({ error: 'Invalid user id' }, 400)
  }

  const currentUser = c.var.user as User
  if (targetId === currentUser.id) {
    return c.json({ error: 'You cannot delete your own account' }, 400)
  }

  // attachments.owner_user_id was added via ALTER TABLE without ON DELETE CASCADE,
  // so remove the user's attachments first (and clean up their R2 objects).
  const { results: userAttachments } = await c.env.DB.prepare(
    `SELECT url, cdn_key FROM attachments WHERE owner_user_id = ?`
  ).bind(targetId).all<{ url: string; cdn_key: string | null }>()

  const [, userDeleteResult] = await c.env.DB.batch([
    c.env.DB.prepare(`DELETE FROM attachments WHERE owner_user_id = ?`).bind(targetId),
    c.env.DB.prepare(`DELETE FROM users WHERE id = ?`).bind(targetId),
  ])

  if (userDeleteResult.meta.changes === 0) return c.json({ error: 'User not found' }, 404)

  const attachmentKeys = userAttachments.map((a) => a.url).filter(Boolean)
  const cdnKeys = userAttachments.map((a) => a.cdn_key).filter((k): k is string => Boolean(k))
  if (attachmentKeys.length || cdnKeys.length) {
    c.executionCtx.waitUntil(
      Promise.allSettled([
        attachmentKeys.length && c.env.ATTACHMENTS ? c.env.ATTACHMENTS.delete(attachmentKeys) : Promise.resolve(),
        cdnKeys.length && c.env.CDN_BUCKET ? c.env.CDN_BUCKET.delete(cdnKeys) : Promise.resolve(),
      ]),
    )
  }

  return c.json({ ok: true, id: targetId })
})

// ─── Admin Invite Codes BREAD ─────────────────────────────────────────────────

// GET /api/admin/invites — list all invite codes with computed status (admin only)
app.get('/api/admin/invites', authMiddleware, async (c) => {
  const deny = requireAdmin(c)
  if (deny) return deny

  const invites = await listInviteCodes(c.env.DB)
  const now = new Date().toISOString()

  const withStatus = invites.map((invite) => {
    let status: 'active' | 'revoked' | 'expired' | 'used_up' = 'active'
    if (invite.revoked_at) status = 'revoked'
    else if (invite.expires_at <= now) status = 'expired'
    else if (invite.use_count >= invite.max_uses) status = 'used_up'
    return { ...invite, status }
  })

  return c.json({ invites: withStatus })
})

// POST /api/admin/invites — create a new invite code (admin only)
// Body: { note?: string, max_uses?: number, expires_in_days?: number }
app.post('/api/admin/invites', authMiddleware, async (c) => {
  const deny = requireAdmin(c)
  if (deny) return deny

  const currentUser = c.var.user as User

  let body: unknown
  try { body = await c.req.json() } catch { body = {} }
  const patch = (typeof body === 'object' && body !== null) ? body as Record<string, unknown> : {}

  const note = typeof patch.note === 'string' && patch.note.trim().length > 0 ? patch.note.trim() : undefined

  let maxUses = 1
  if ('max_uses' in patch) {
    const n = Number(patch.max_uses)
    if (!Number.isInteger(n) || n < 1) return c.json({ error: 'max_uses must be an integer >= 1' }, 400)
    maxUses = n
  }

  let expiresInDays = 7
  if ('expires_in_days' in patch) {
    const n = Number(patch.expires_in_days)
    if (!Number.isFinite(n) || n <= 0) return c.json({ error: 'expires_in_days must be a positive number' }, 400)
    expiresInDays = n
  }

  const invite = await createInviteCode(c.env.DB, {
    created_by: currentUser.id,
    note,
    max_uses: maxUses,
    expires_in_days: expiresInDays,
  })

  return c.json({ invite }, 201)
})

// PATCH /api/admin/invites/:id/revoke — revoke an invite code (admin only)
app.patch('/api/admin/invites/:id/revoke', authMiddleware, async (c) => {
  const deny = requireAdmin(c)
  if (deny) return deny

  const inviteId = parseInt(c.req.param('id') ?? '', 10)
  if (!Number.isInteger(inviteId) || inviteId < 1) return c.json({ error: 'Invalid invite id' }, 400)

  const revoked = await revokeInviteCode(c.env.DB, inviteId)
  if (!revoked) return c.json({ error: 'Invite not found or already revoked' }, 404)

  return c.json({ ok: true, invite: revoked })
})

// GET /api/admin/invites/:id/redemptions — list users who redeemed an invite code (admin only)
app.get('/api/admin/invites/:id/redemptions', authMiddleware, async (c) => {
  const deny = requireAdmin(c)
  if (deny) return deny

  const inviteId = parseInt(c.req.param('id') ?? '', 10)
  if (!Number.isInteger(inviteId) || inviteId < 1) return c.json({ error: 'Invalid invite id' }, 400)

  const redemptions = await getInviteRedemptions(c.env.DB, inviteId)
  return c.json({ redemptions })
})

// ─── Admin RSS Feeds BREAD ────────────────────────────────────────────────────

// GET /api/admin/feeds — list all feeds with per-feed stats
app.get('/api/admin/feeds', authMiddleware, async (c) => {
  const deny = requireAdmin(c)
  if (deny) return deny

  const rows = await c.env.DB.prepare(`
    SELECT
      f.id, f.url, f.name, f.is_active, f.last_fetched_at, f.created_at,
      COUNT(r.id)                                            AS item_count,
      SUM(CASE WHEN r.ai_processed_at IS NULL THEN 1 ELSE 0 END) AS ai_pending
    FROM rss_feeds f
    LEFT JOIN rss_items r ON r.feed_id = f.id
    GROUP BY f.id
    ORDER BY f.name ASC
  `).all()

  return c.json({ feeds: rows.results })
})

// POST /api/admin/feeds/test — validate a URL (no DB write)
app.post('/api/admin/feeds/test', authMiddleware, async (c) => {
  const deny = requireAdmin(c)
  if (deny) return deny

  let body: unknown
  try { body = await c.req.json() } catch { return c.json({ error: 'Invalid JSON body' }, 400) }
  if (typeof body !== 'object' || body === null) return c.json({ error: 'Invalid body' }, 400)
  const { url } = body as Record<string, unknown>
  if (typeof url !== 'string' || !url.startsWith('http')) return c.json({ error: 'url must be an http/https string' }, 400)

  try {
    const items = await fetchFeed(url)
    if (items.length === 0) return c.json({ error: 'Feed parsed but contained no items' }, 422)

    // Extract channel title from the raw XML — fetchFeed only returns items, so re-fetch for the title
    const xmlRes = await fetch(url, { headers: { 'User-Agent': 'Lumin-RSS/1.0' } })
    const xml = await xmlRes.text()

    const channelTitleMatch = xml.match(/<title[^>]*>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?<\/title>/is)
    const feedTitle = channelTitleMatch ? channelTitleMatch[1].trim().replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>') : ''

    const newest = items[0]
    return c.json({
      ok: true,
      feed_title: feedTitle,
      item_count: items.length,
      newest_item: { title: newest.title, published_at: newest.publishedAt },
    })
  } catch (err) {
    return c.json({ error: (err as Error).message ?? 'Failed to fetch feed' }, 422)
  }
})

// POST /api/admin/feeds — add a new feed
app.post('/api/admin/feeds', authMiddleware, async (c) => {
  const deny = requireAdmin(c)
  if (deny) return deny

  let body: unknown
  try { body = await c.req.json() } catch { return c.json({ error: 'Invalid JSON body' }, 400) }
  if (typeof body !== 'object' || body === null) return c.json({ error: 'Invalid body' }, 400)

  const { url, name } = body as Record<string, unknown>
  if (typeof url !== 'string' || !url.startsWith('http')) return c.json({ error: 'url must be an http/https string' }, 400)
  if (typeof name !== 'string' || name.trim().length === 0) return c.json({ error: 'name is required' }, 400)

  try {
    const result = await c.env.DB.prepare(
      `INSERT INTO rss_feeds (url, name) VALUES (?, ?)`
    ).bind(url.trim(), name.trim()).run()
    return c.json({ ok: true, id: result.meta.last_row_id }, 201)
  } catch (err) {
    const msg = (err as Error).message ?? ''
    if (msg.includes('UNIQUE')) return c.json({ error: 'A feed with that URL already exists' }, 409)
    throw err
  }
})

// PATCH /api/admin/feeds/:id — update name and/or is_active
app.patch('/api/admin/feeds/:id', authMiddleware, async (c) => {
  const deny = requireAdmin(c)
  if (deny) return deny

  const feedId = parseInt(c.req.param('id') ?? '', 10)
  if (!Number.isInteger(feedId) || feedId < 1) return c.json({ error: 'Invalid feed id' }, 400)

  let body: unknown
  try { body = await c.req.json() } catch { return c.json({ error: 'Invalid JSON body' }, 400) }
  if (typeof body !== 'object' || body === null) return c.json({ error: 'Invalid body' }, 400)

  const patch = body as Record<string, unknown>
  const setClauses: string[] = []
  const bindings: (string | number)[] = []

  if ('name' in patch) {
    if (typeof patch.name !== 'string' || patch.name.trim().length === 0) return c.json({ error: 'name must be a non-empty string' }, 400)
    setClauses.push('name = ?')
    bindings.push(patch.name.trim())
  }
  if ('is_active' in patch) {
    if (patch.is_active !== true && patch.is_active !== false) return c.json({ error: 'is_active must be true or false' }, 400)
    setClauses.push('is_active = ?')
    bindings.push(patch.is_active ? 1 : 0)
  }

  if (setClauses.length === 0) return c.json({ error: 'No valid fields to update' }, 400)

  bindings.push(feedId)
  const result = await c.env.DB.prepare(
    `UPDATE rss_feeds SET ${setClauses.join(', ')} WHERE id = ?`
  ).bind(...bindings).run()

  if (result.meta.changes === 0) return c.json({ error: 'Feed not found' }, 404)
  return c.json({ ok: true, id: feedId })
})

// DELETE /api/admin/feeds/:id — delete feed + cascade rss_items
app.delete('/api/admin/feeds/:id', authMiddleware, async (c) => {
  const deny = requireAdmin(c)
  if (deny) return deny

  const feedId = parseInt(c.req.param('id') ?? '', 10)
  if (!Number.isInteger(feedId) || feedId < 1) return c.json({ error: 'Invalid feed id' }, 400)

  const result = await c.env.DB.prepare(
    `DELETE FROM rss_feeds WHERE id = ?`
  ).bind(feedId).run()

  if (result.meta.changes === 0) return c.json({ error: 'Feed not found' }, 404)
  return c.json({ ok: true, id: feedId })
})

// POST /api/admin/feeds/:id/fetch — trigger a manual ingest for one feed
app.post('/api/admin/feeds/:id/fetch', authMiddleware, async (c) => {
  const deny = requireAdmin(c)
  if (deny) return deny

  const feedId = parseInt(c.req.param('id') ?? '', 10)
  if (!Number.isInteger(feedId) || feedId < 1) return c.json({ error: 'Invalid feed id' }, 400)

  const feedRow = await c.env.DB.prepare(
    `SELECT id, url, name FROM rss_feeds WHERE id = ?`
  ).bind(feedId).first() as { id: number; url: string; name: string } | null

  if (!feedRow) return c.json({ error: 'Feed not found' }, 404)

  const now = new Date()
  const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString()

  try {
    const items = await fetchFeed(feedRow.url)
    let inserted = 0
    for (const item of items) {
      const keywords = extractKeywords(item.title)
      const tagList = buildTagList(item.categories, keywords)
      const res = await c.env.DB.prepare(`
        INSERT OR IGNORE INTO rss_items
          (feed_id, guid, url, title, summary, tag_list, published_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(feedRow.id, item.guid, item.url, item.title, item.summary, tagList, item.publishedAt, expiresAt).run()
      if (res.meta.changes > 0) inserted++
    }
    await c.env.DB.prepare(`UPDATE rss_feeds SET last_fetched_at = ? WHERE id = ?`).bind(now.toISOString(), feedRow.id).run()
    return c.json({ ok: true, fetched: items.length, inserted, last_fetched_at: now.toISOString() })
  } catch (err) {
    return c.json({ error: (err as Error).message ?? 'Fetch failed' }, 502)
  }
})

// ─── Admin API Tokens ─────────────────────────────────────────────────────────

// GET /api/admin/tokens — list all tokens across all users with owner handle
app.get('/api/admin/tokens', authMiddleware, async (c) => {
  const deny = requireAdmin(c)
  if (deny) return deny

  const rows = await c.env.DB.prepare(`
    SELECT t.id, t.name, t.scopes, t.last_used_at, t.expires_at, t.created_at,
           u.id AS user_id, u.slug_prefix
    FROM api_tokens t
    JOIN users u ON u.id = t.user_id
    ORDER BY t.created_at DESC
  `).all()

  return c.json({ tokens: rows.results })
})

// DELETE /api/admin/tokens/:id — admin force-revoke any user's token
app.delete('/api/admin/tokens/:id', authMiddleware, async (c) => {
  const deny = requireAdmin(c)
  if (deny) return deny

  const tokenId = parseInt(c.req.param('id') ?? '', 10)
  if (!Number.isInteger(tokenId) || tokenId < 1) return c.json({ error: 'Invalid token id' }, 400)

  const result = await c.env.DB.prepare(
    `DELETE FROM api_tokens WHERE id = ?`
  ).bind(tokenId).run()

  if (result.meta.changes === 0) return c.json({ error: 'Token not found' }, 404)
  return c.json({ ok: true, id: tokenId })
})

// ─── Front-end HTML (Vite-built pages + legacy SPA routes) ──────────────────
const serveBuiltPage = async (c: Context<{ Bindings: Env; Variables: Variables }>) => {
  const res = await c.env.ASSETS.fetch(c.req.raw)
  return new Response(res.body, res)
}
const serveBuiltPageAs = (assetPath: string) => async (c: Context<{ Bindings: Env; Variables: Variables }>) => {
  const url = new URL(c.req.url)
  // Cloudflare ASSETS canonicalizes *.html with a redirect to the extensionless path;
  // fetch the extensionless path directly so ASSETS returns 200 OK with no redirect loop.
  url.pathname = assetPath.replace(/\.html$/, '')
  const res = await c.env.ASSETS.fetch(new Request(url.toString(), { method: 'GET', headers: c.req.raw.headers }))
  return new Response(res.body, res)
}
const serveBookmarksPage = serveBuiltPageAs('/bookmarks')

const exploreNavSlot = `<div class="hidden sm:flex items-center rounded-full border border-g-border bg-[#F8F9FA] p-0.5 gap-0.5 flex-shrink-0"><button id="btn-mine" onclick="setMode('personal')" class="flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-full transition-colors">Mine</button><button id="btn-all" onclick="setMode('community')" class="flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-full transition-colors">All</button></div>`
const exploreHeader = renderHeader({ activePage: 'explore', pageTitle: 'Explore', searchPlaceholder: 'Filter tags', navTopTitle: 'Top tags', showAdd: false, dropdownItems: 'compact', showMobileFooter: true, navSlot: exploreNavSlot })
const hexploreHeader = renderHeader({ activePage: 'explore', pageTitle: 'HExplore', searchPlaceholder: 'Filter tags', navTopTitle: 'Top tags', showAdd: false, dropdownItems: 'compact', showMobileFooter: true, navSlot: exploreNavSlot })

const newsHeader = renderHeader({ activePage: 'news', pageTitle: 'News', searchPlaceholder: 'Filter topics', navTopTitle: 'All topics', showAdd: false, dropdownItems: 'compact', showMobileFooter: true })
app.get('/', (c) => {
  const authParam = c.req.query('auth')
  if (authParam === 'login' || authParam === 'register') {
    const reqUrl = new URL(c.req.url)
    return c.redirect(`/login${reqUrl.search}`, 302)
  }
  const hasAuthCookie = !!getCookie(c, SESSION_COOKIE)
  const hasQuery = Object.keys(c.req.query()).length > 0
  if (!hasAuthCookie && !hasQuery) return c.html(landingHtml as string)
  return serveBookmarksPage(c)
})
app.get('/landing', (c) => c.html(landingHtml as string))
app.get('/add', serveBookmarksPage)
app.get('/bookmarks', serveBookmarksPage)
app.get('/v/:dashboardTag', (c) => c.html(stationHtml as string))
app.get('/e', (c) => c.html((exploreHtml as string).replace('%%HEADER%%', exploreHeader)))
app.get('/e/:dashboardTag', (c) => c.html((exploreHtml as string).replace('%%HEADER%%', exploreHeader)))
app.get('/he/:dashboardTag', (c) => c.html((hexploreHtml as string).replace('%%HEADER%%', hexploreHeader)))
app.get('/h/:bookmarkId', (c) => c.html(homepageHtml as string))
app.get('/m/:bookmarkId', (c) => c.html(mobileHtml as string))
app.get('/:handle/share/:tag', (c) => c.html(shareTagHtml as string))
app.get('/n', (c) => c.html((newsHtml as string).replace('%%HEADER%%', newsHeader)))
app.get('/n/:tag', (c) => c.html((newsHtml as string).replace('%%HEADER%%', newsHeader)))
app.get('/import/pinboard', (c) => c.html(importPinboardHtml as string))
app.get('/import/browser', (c) => c.html(importBrowserHtml as string))
app.get('/admin', (c) => c.html(adminHtml as string))
app.get('/admin/cdn', (c) => c.html(cdnHtml as string))
app.get('/analytics', (c) => c.html(analyticsHtml as string))
app.get('/settings', (c) => c.html(settingsHtml as string))

// ─── Public blog pages ───────────────────────────────────────────────────────
const BLOG_OG_DEFAULTS = {
  title: 'The Analog Pixel',
  desc: 'Exploring Tech, Art and Life',
}
// Fallback share-card image (1200x630 banner) used whenever a post has no image attachment.
const BLOG_OG_DEFAULT_IMAGE = 'https://cdn.d11cloud.com/brand/og-default-3.jpg'

function injectBlogOg(
  html: string,
  baseUrl: string,
  og: { title: string; desc: string; image: string; published?: string | null; jsonLd?: object | null; ssr?: { key: string; html: string } | null },
): string {
  const publishedMeta = og.published
    ? `<meta property="article:published_time" content="${escapeHtmlAttr(og.published)}">`
    : ''
  // `<` is escaped so post text can never close the script tag.
  const jsonLd = og.jsonLd
    ? `<script type="application/ld+json">${JSON.stringify(og.jsonLd).replace(/</g, '\\u003c')}</script>`
    : ''
  const ssrAttr = og.ssr ? ` data-ssr="${escapeHtmlAttr(og.ssr.key)}"` : ''
  // Function replacers: content may contain "$&"-style sequences that string replacers would interpret.
  return html
    .replace(/%%OG_TITLE%%/g, () => escapeHtmlAttr(og.title))
    .replace(/%%OG_DESC%%/g, () => escapeHtmlAttr(og.desc))
    .replace(/%%OG_URL%%/g, () => escapeHtmlAttr(baseUrl))
    .replace(/%%OG_IMAGE%%/g, () => escapeHtmlAttr(og.image))
    .replace(/%%OG_PUBLISHED_META%%/g, () => publishedMeta)
    .replace(/%%SEO_JSONLD%%/g, () => jsonLd)
    .replace(/%%SSR_ATTR%%/g, () => ssrAttr)
    .replace(/%%SSR_CONTENT%%/g, () => og.ssr?.html ?? '')
}

function escapeHtmlAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// Canonical URLs always use the primary domain, regardless of which host served the request.
function blogCanonical(path: string): string {
  return `${BLOG_PRIMARY_ORIGIN}${path}`
}

// Shared SSR for /blog (page 1) and /blog/page/:n — mirrors the SPA's paged home list for crawlers.
async function renderBlogListPage(c: Context<{ Bindings: Env; Variables: Variables }>, page: number) {
  const rows = await listBlogPosts(c.env.DB, { limit: BLOG_PAGE_SIZE + 1, offset: (page - 1) * BLOG_PAGE_SIZE })
  const posts = rows.slice(0, BLOG_PAGE_SIZE)
  const hasMore = rows.length > BLOG_PAGE_SIZE
  const path = page === 1 ? '/blog' : `/blog/page/${page}`
  const canonical = blogCanonical(path)
  if (page > 1 && posts.length === 0) {
    return c.html(injectBlogOg(blogHtml as string, canonical, { ...BLOG_OG_DEFAULTS, image: BLOG_OG_DEFAULT_IMAGE }), 404)
  }
  const pageHref = (n: number) => (n <= 1 ? '/blog' : `/blog/page/${n}`)
  const title = page === 1 ? BLOG_OG_DEFAULTS.title : `Page ${page} — ${BLOG_OG_DEFAULTS.title}`
  // Crawler-visible list; the SPA replaces #app on load.
  const ssrHtml = `<h1>${escapeHtmlAttr(title)}</h1>` + posts.map((post) => `
    <article>
      <h2><a href="/blog/${escapeHtmlAttr(post.slug ?? '')}">${escapeHtmlAttr(post.title || 'Untitled')}</a></h2>
      <p>${escapeHtmlAttr(post.excerpt || '')}</p>
    </article>`).join('') + `
    <nav>
      ${page > 1 ? `<a href="${pageHref(page - 1)}" rel="prev">Newer posts</a>` : ''}
      ${hasMore ? `<a href="${pageHref(page + 1)}" rel="next">Older posts</a>` : ''}
      <a href="/blog/archive">Archive</a>
    </nav>`
  return c.html(injectBlogOg(blogHtml as string, canonical, {
    title,
    desc: BLOG_OG_DEFAULTS.desc,
    image: BLOG_OG_DEFAULT_IMAGE,
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'Blog',
      name: BLOG_OG_DEFAULTS.title,
      description: BLOG_OG_DEFAULTS.desc,
      url: canonical,
    },
    ssr: { key: path, html: ssrHtml },
  }))
}

app.get('/blog', (c) => renderBlogListPage(c, 1))

// Static routes registered before the /:slug param route below so "archive"/"page" aren't treated as post slugs.
app.get('/blog/page/:n', (c) => {
  const n = c.req.param('n')
  if (!/^\d+$/.test(n)) return c.notFound()
  const page = Number(n)
  if (page <= 1) return c.redirect('/blog', 301)
  if (page > 1000) return c.notFound()
  return renderBlogListPage(c, page)
})

app.get('/blog/archive', async (c) => {
  const posts = await listBlogArchive(c.env.DB)
  // Crawler-visible full index of every post — strong internal linking for the long tail of old posts.
  const ssrHtml = `<h1>Archive</h1><ul>` + posts.map((post) => `
    <li><time datetime="${escapeHtmlAttr(post.published_at ?? '')}">${escapeHtmlAttr((post.published_at ?? '').slice(0, 10))}</time>
      <a href="/blog/${escapeHtmlAttr(post.slug ?? '')}">${escapeHtmlAttr(post.title || 'Untitled')}</a></li>`).join('') + `</ul>`
  return c.html(injectBlogOg(blogHtml as string, blogCanonical('/blog/archive'), {
    title: 'Archive — The Analog Pixel',
    desc: BLOG_OG_DEFAULTS.desc,
    image: BLOG_OG_DEFAULT_IMAGE,
    ssr: { key: '/blog/archive', html: ssrHtml },
  }))
})

app.get('/blog/:slug', async (c) => {
  const slug = c.req.param('slug')
  const url = blogCanonical(`/blog/${encodeURIComponent(slug)}`)
  const post = await getBlogPostBySlug(c.env.DB, slug)
  if (!post) {
    return c.html(injectBlogOg(blogHtml as string, url, { ...BLOG_OG_DEFAULTS, image: BLOG_OG_DEFAULT_IMAGE }), 404)
  }
  const attachments = await listBlogAttachments(c.env.DB, post.note_id)
  const image = attachments.find((a) => a.content_type.startsWith('image/'))?.cdn_url || BLOG_OG_DEFAULT_IMAGE
  const desc = post.excerpt || BLOG_OG_DEFAULTS.desc
  const body = await renderMarkdownToHtml(rewriteContentToCdnUrls(post.content, attachments), { embeds: true })
  const tags: string[] = (() => { try { return JSON.parse(post.tag_list || '[]') } catch { return [] } })()
  const ssrHtml = `<article class="mt-4">
    <h1 class="text-2xl font-bold">${escapeHtmlAttr(post.title || 'Untitled')}</h1>
    <p class="text-xs text-g-gray mt-1"><time datetime="${escapeHtmlAttr(post.published_at ?? '')}">${escapeHtmlAttr((post.published_at ?? '').slice(0, 10))}</time></p>
    <div class="blog-body mt-6">${body}</div>
  </article>`
  return c.html(injectBlogOg(blogHtml as string, url, {
    title: post.title || 'Untitled',
    desc,
    image,
    published: post.published_at,
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'BlogPosting',
      headline: post.title || 'Untitled',
      description: desc,
      image: [image],
      datePublished: post.published_at,
      dateModified: post.last_modified_at || post.published_at,
      mainEntityOfPage: { '@type': 'WebPage', '@id': url },
      url,
      keywords: tags.join(', '),
      publisher: { '@type': 'Organization', name: BLOG_OG_DEFAULTS.title, url: BLOG_PRIMARY_ORIGIN },
    },
    ssr: { key: `/blog/${slug}`, html: ssrHtml },
  }))
})

// Dev-only stand-in for the CDN domain: serves CDN_BUCKET objects when running on localhost.
app.get('/cdn-local/*', async (c) => {
  if (new URL(c.req.url).hostname !== 'localhost') return c.notFound()
  const key = decodeURIComponent(new URL(c.req.url).pathname.replace(/^\/cdn-local\//, ''))
  const obj = await c.env.CDN_BUCKET.get(key)
  if (!obj) return c.notFound()
  return new Response(obj.body, { headers: { 'Content-Type': obj.httpMetadata?.contentType ?? 'application/octet-stream' } })
})

app.get('/robots.txt', (c) => {
  c.header('Cache-Control', 'public, max-age=86400')
  return c.text(`User-agent: *\nAllow: /\n\nSitemap: ${BLOG_PRIMARY_ORIGIN}/sitemap.xml\n`)
})

app.get('/sitemap.xml', async (c) => {
  const posts = await listBlogPostsForSitemap(c.env.DB)
  const urls = [
    `  <url><loc>${blogCanonical('/blog')}</loc></url>`,
    `  <url><loc>${blogCanonical('/blog/archive')}</loc></url>`,
    ...posts.map((post) => {
      const lastmod = (post.last_modified_at || post.published_at || '').slice(0, 10)
      return `  <url><loc>${escapeXml(blogCanonical(`/blog/${encodeURIComponent(post.slug as string)}`))}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}</url>`
    }),
  ].join('\n')
  c.header('Content-Type', 'application/xml; charset=utf-8')
  c.header('Cache-Control', 'public, max-age=3600, s-maxage=3600')
  return c.body(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>`)
})

// GET /rss.xml — top-level (not under /api) per spec, same query shape as blog.json but full content.
app.get('/rss.xml', async (c) => {
  const posts = await listBlogPostsForRss(c.env.DB, 20)
  const attachmentsByNoteId = await listBlogAttachmentsForNotes(c.env.DB, posts.map((post) => post.note_id))
  const siteUrl = new URL('/', c.req.url).origin

  const rssItems = (await Promise.all(posts.map(async (post) => {
    const content = rewriteContentToCdnUrls(post.content, attachmentsByNoteId.get(post.note_id) ?? [])
    return `
    <item>
      <title><![CDATA[${post.title}]]></title>
      <link>${siteUrl}/blog/${post.slug}</link>
      <guid isPermaLink="true">${siteUrl}/blog/${post.slug}</guid>
      <pubDate>${new Date(post.published_at as string).toUTCString()}</pubDate>
      <description><![CDATA[${await renderMarkdownToHtml(content)}]]></description>
    </item>
  `
  }))).join('')

  const rssXml = `<?xml version="1.0" encoding="UTF-8" ?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>Lumin Blog</title>
    <link>${siteUrl}/blog</link>
    <description>Notes and thoughts from d11.me</description>
    <language>en-us</language>
    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
    <atom:link href="${siteUrl}/rss.xml" rel="self" type="application/rss+xml" />
    ${rssItems}
  </channel>
</rss>`

  c.header('Content-Type', 'application/xml; charset=utf-8')
  c.header('Cache-Control', 'public, max-age=3600, s-maxage=3600')
  return c.body(rssXml)
})
app.get('/login', serveBuiltPage)
app.get('/auth/verify', serveBuiltPageAs('/verify'))
app.get('/verify', serveBuiltPage)
app.get('/notes', serveBuiltPage)
app.get('/chat', serveBuiltPage)
app.get('/drive', serveBuiltPage)
app.get('/health', serveBuiltPage)
app.get('/health/report', (c) => c.html(healthReportHtml as string))
app.get('/food', serveBuiltPage)
app.get('/start', (c) => c.html(startHtml as string))
app.get('/s', (c) => c.html(startHtml as string))

// GET /homepage — redirect to the user's configured homepage URL, or /n as a fallback
app.get('/homepage', async (c) => {
  const user = await resolveOptionalSession(c)
  if (user) {
    const homepageUrl = await getSetting(c.env.DB, user.id, 'system', 'homepage_url')
    if (typeof homepageUrl === 'string' && homepageUrl.trim()) {
      return c.redirect(homepageUrl, 302)
    }
  }

  return c.redirect('/n', 302)
})

// ─── 404 catch-all ────────────────────────────────────────────────────────────
app.notFound((c) => c.json({ error: 'Not Found' }, 404))

// ─── Cron Trigger: RSS ingest ────────────────────────────────────────────────
async function scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
  ctx.waitUntil(ingestAllFeeds(env))
}

async function ingestAllFeeds(env: Env): Promise<void> {
  // Load active feeds
  const feedRows = await env.DB.prepare(
    'SELECT id, url, name FROM rss_feeds WHERE is_active = 1'
  ).all()

  const now = new Date()
  const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString()

  for (const feed of feedRows.results as { id: number; url: string; name: string }[]) {
    try {
      const items = await fetchFeed(feed.url)

      for (const item of items) {
        const keywords = extractKeywords(item.title)
        const tagList = buildTagList(item.categories, keywords)

        await env.DB.prepare(`
          INSERT OR IGNORE INTO rss_items
            (feed_id, guid, url, title, summary, tag_list, published_at, expires_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).bind(
          feed.id,
          item.guid,
          item.url,
          item.title,
          item.summary,
          tagList,
          item.publishedAt,
          expiresAt,
        ).run()
      }

      // Update last_fetched_at
      await env.DB.prepare(
        `UPDATE rss_feeds SET last_fetched_at = ? WHERE id = ?`
      ).bind(now.toISOString(), feed.id).run()

    } catch (err) {
      // Log but don't abort the whole run — one bad feed shouldn't block others
      console.error(`[rss] Failed to ingest feed ${feed.name}: ${(err as Error).message}`)
    }
  }

  // Hard delete expired items
  await env.DB.prepare(
    `DELETE FROM rss_items WHERE expires_at < ?`
  ).bind(now.toISOString()).run()
}

export default { fetch: app.fetch, scheduled }

// ─── Helpers ──────────────────────────────────────────────────────────────────

function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}
