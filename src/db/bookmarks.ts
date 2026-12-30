// src/db/bookmarks.ts — D1 helper functions for the bookmarks table

import type { Bookmark, ClickEvent, CreateBookmarkInput, UpdateBookmarkInput, ListBookmarksOptions } from './types.ts'
import { toFtsQuery } from '../utils/search.ts'
import { extractReferrerHost, parseUserAgent, type DeviceType } from '../utils/userAgent.ts'

// ─── Read ─────────────────────────────────────────────────────────────────────

/** Paginated list of bookmarks for a user with optional sort/filter. */
export async function listBookmarks(
    db: D1Database,
    opts: ListBookmarksOptions,
): Promise<{ bookmarks: Bookmark[]; total: number }> {
    const {
        user_id,
        sort = 'created_at',
        order = 'DESC',
        tag,
        tags: tagsOpt,
        search,
        since,
        before,
        include_archived = false,
        unread = false,
        page = 1,
        per_page = 25,
    } = opts

    // Normalise: prefer tags[] over legacy tag string
    const activeTags: string[] = tagsOpt && tagsOpt.length > 0
        ? tagsOpt
        : tag ? [tag] : []

    // Allowlist sort columns to prevent injection
    const safeSort = (['created_at', 'title', 'hit_count', 'last_accessed'] as const).includes(sort)
        ? sort
        : 'created_at'
    const safeOrder = order === 'ASC' ? 'ASC' : 'DESC'

    const conditions: string[] = ['b.user_id = ?']
    const bindings: (string | number)[] = [user_id]

    if (!include_archived) {
        conditions.push('b.is_archived = 0')
    }

    for (const t of activeTags) {
        conditions.push(`(b.tag_list LIKE ? OR b.ai_tags LIKE ?)`)
        bindings.push(`%"${t}"%`, `%"${t}"%`)
    }

    if (since) {
        conditions.push(`b.created_at >= ?`)
        bindings.push(since)
    }

    if (before) {
        conditions.push(`b.created_at <= ?`)
        bindings.push(before)
    }

    if (unread) {
        conditions.push('b.hit_count = 0')
    }

    const useFts = Boolean(search)
    let from: string
    let ftsBindings: string[] = []

    if (useFts) {
        // FTS5 MATCH with prefix wildcard — "Wed"* matches "Wednesday" etc.
        from = `FROM bookmarks b JOIN bookmarks_fts fts ON fts.rowid = b.id`
        conditions.push(`bookmarks_fts MATCH ?`)
        ftsBindings = [toFtsQuery(search!) ?? search!]
    } else {
        from = `FROM bookmarks b`
    }

    const where = conditions.join(' AND ')
    const offset = (page - 1) * per_page

    // FTS bindings go after all other WHERE bindings (the MATCH ? is last condition)
    const allBindings: (string | number)[] = [...bindings, ...ftsBindings]

    const orderClause = useFts
        ? `ORDER BY rank, b.${safeSort} ${safeOrder}`
        : `ORDER BY b.${safeSort} ${safeOrder}`

    const [rowsResult, countResult] = await Promise.all([
        db
            .prepare(
                `SELECT b.* ${from} WHERE ${where}
         ${orderClause}
         LIMIT ? OFFSET ?`,
            )
            .bind(...allBindings, per_page, offset)
            .all<Bookmark>(),
        db
            .prepare(`SELECT COUNT(*) AS cnt ${from} WHERE ${where}`)
            .bind(...allBindings)
            .first<{ cnt: number }>(),
    ])

    return {
        bookmarks: rowsResult.results,
        total: countResult?.cnt ?? 0,
    }
}

/** Get a single bookmark by id, scoped to a user. */
export async function getBookmark(
    db: D1Database,
    id: number,
    userId: number,
): Promise<Bookmark | null> {
    const result = await db
        .prepare('SELECT * FROM bookmarks WHERE id = ? AND user_id = ? LIMIT 1')
        .bind(id, userId)
        .first<Bookmark>()
    return result ?? null
}

/** Resolve a short link slug to its bookmark (public or owned by userId). */
export async function getBookmarkBySlug(
    db: D1Database,
    slug: string,
    requestingUserId?: number,
): Promise<Bookmark | null> {
    // Return public bookmarks to anyone, or any bookmark to its owner
    const result = await db
        .prepare(
            `SELECT * FROM bookmarks
       WHERE slug = ?
         AND (is_public = 1 OR user_id = ?)
         AND (expires_at IS NULL OR expires_at > strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
       LIMIT 1`,
        )
        .bind(slug, requestingUserId ?? -1)
        .first<Bookmark>()
    return result ?? null
}

/** Check whether a slug is already taken globally across all bookmarks. */
export async function isSlugAvailable(
    db: D1Database,
    slug: string,
): Promise<boolean> {
    const row = await db
        .prepare('SELECT id FROM bookmarks WHERE slug = ? LIMIT 1')
        .bind(slug)
        .first<{ id: number }>()
    return row === null
}

/** Return tags with usage counts for a user, sorted by count desc then name asc. */
export async function listTags(db: D1Database, userId: number): Promise<{ tag: string; count: number }[]> {
    const rows = await db
        .prepare('SELECT tag_list FROM bookmarks WHERE user_id = ? AND tag_list != ?')
        .bind(userId, '[]')
        .all<{ tag_list: string }>()

    const counts = new Map<string, number>()
    for (const row of rows.results) {
        try {
            const tags: string[] = JSON.parse(row.tag_list)
            tags.forEach((t) => counts.set(t, (counts.get(t) ?? 0) + 1))
        } catch {
            // malformed JSON — skip
        }
    }
    return Array.from(counts.entries())
        .map(([tag, count]) => ({ tag, count }))
        .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
}

// ─── Write ────────────────────────────────────────────────────────────────────

/** Insert a new bookmark. Returns the created row. */
export async function createBookmark(
    db: D1Database,
    input: CreateBookmarkInput,
): Promise<Bookmark> {
    const {
        user_id,
        url,
        slug,
        title = null,
        short_description = null,
        favicon_url = null,
        is_public = false,
        tag_list = [],
        expires_at = null,
        ai_summary = null,
        ai_tags,
    } = input

    const result = await db
        .prepare(
            `INSERT INTO bookmarks
         (user_id, url, slug, title, short_description, favicon_url,
          is_public, tag_list, expires_at, ai_summary, ai_tags)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       RETURNING *`,
        )
        .bind(
            user_id,
            url,
            slug,
            title,
            short_description,
            favicon_url,
            is_public ? 1 : 0,
            JSON.stringify(tag_list),
            expires_at,
            ai_summary,
            ai_tags !== undefined ? JSON.stringify(ai_tags) : null,
        )
        .first<Bookmark>()

    if (!result) throw new Error('Failed to create bookmark')
    return result
}

/** Partially update a bookmark. Returns the updated row. */
export async function updateBookmark(
    db: D1Database,
    id: number,
    userId: number,
    input: UpdateBookmarkInput,
): Promise<Bookmark | null> {
    const map: Record<string, unknown> = {}

    if (input.url !== undefined) map.url = input.url
    if (input.slug !== undefined) map.slug = input.slug
    if (input.title !== undefined) map.title = input.title
    if (input.short_description !== undefined) map.short_description = input.short_description
    if (input.favicon_url !== undefined) map.favicon_url = input.favicon_url
    if (input.is_public !== undefined) map.is_public = input.is_public ? 1 : 0
    if (input.is_archived !== undefined) map.is_archived = input.is_archived ? 1 : 0
    if (input.tag_list !== undefined) map.tag_list = JSON.stringify(input.tag_list)
    if ('expires_at' in input) map.expires_at = input.expires_at ?? null
    if ('ai_summary' in input) map.ai_summary = input.ai_summary ?? null
    if (input.ai_tags !== undefined) map.ai_tags = JSON.stringify(input.ai_tags)

    const fields = Object.keys(map)
    if (fields.length === 0) return getBookmark(db, id, userId)

    const setClauses = fields.map((f) => `${f} = ?`).join(', ')
    const values = fields.map((f) => map[f] as string | number | null)

    const result = await db
        .prepare(
            `UPDATE bookmarks
       SET ${setClauses}, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
       WHERE id = ? AND user_id = ?
       RETURNING *`,
        )
        .bind(...values, id, userId)
        .first<Bookmark>()

    return result ?? null
}

/** Delete a bookmark. Returns true if a row was deleted. */
export async function deleteBookmark(
    db: D1Database,
    id: number,
    userId: number,
): Promise<boolean> {
    const result = await db
        .prepare('DELETE FROM bookmarks WHERE id = ? AND user_id = ?')
        .bind(id, userId)
        .run()
    return (result.meta.changes ?? 0) > 0
}

// ─── Analytics ────────────────────────────────────────────────────────────────

/** Increment hit_count, update last_accessed, and log a click event. */
export async function recordClick(
    db: D1Database,
    bookmarkId: number,
    referrer: string | null,
    userAgent: string | null,
): Promise<void> {
    await db.batch([
        db
            .prepare(
                `UPDATE bookmarks
         SET hit_count = hit_count + 1,
             last_accessed = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
         WHERE id = ?`,
            )
            .bind(bookmarkId),
        db
            .prepare(
                `INSERT INTO click_events (bookmark_id, referrer, user_agent)
         VALUES (?, ?, ?)`,
            )
            .bind(bookmarkId, referrer, userAgent),
    ])
}

export type SlugSearchItem = {
    id: number
    slug: string
    title: string | null
    url: string
    is_public: number
    hit_count: number
    last_accessed: string | null
    created_at: string
    owner_handle: string
}

export type SlugReportBreakdownItem = {
    name: string
    count: number
}

export type SlugReportDailyItem = {
    date: string
    total: number
    humans: number
    bots: number
}

export type SlugReportEvent = {
    id: number
    clicked_at: string
    referrer: string | null
    referrer_host: string
    user_agent: string | null
    browser: string
    os: string
    device: DeviceType
    is_bot: boolean
}

export type SlugClickReport = {
    bookmark: SlugSearchItem
    filters: {
        days: number | null
        exclude_bots: boolean
    }
    summary: {
        total_clicks: number
        all_time_hits: number
        human_clicks: number
        bot_clicks: number
        unique_referrers: number
        first_click_at: string | null
        last_click_at: string | null
        truncated: boolean
    }
    daily: SlugReportDailyItem[]
    browsers: SlugReportBreakdownItem[]
    operating_systems: SlugReportBreakdownItem[]
    devices: SlugReportBreakdownItem[]
    referrers: SlugReportBreakdownItem[]
    events: SlugReportEvent[]
    pagination: {
        page: number
        per_page: number
        total: number
        total_pages: number
    }
}

function escapeLike(raw: string): string {
    return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`)
}

/**
 * Search bookmarks by slug (or return top-clicked slugs when query is empty).
 * Omit userId for global admin scope.
 */
export async function searchSlugsForReport(
    db: D1Database,
    opts: { userId?: number; query?: string; limit?: number },
): Promise<SlugSearchItem[]> {
    const limit = Math.max(1, Math.min(opts.limit ?? 20, 50))
    const q = (opts.query ?? '').trim().toLowerCase()
    const conditions: string[] = []
    const params: unknown[] = []

    if (opts.userId !== undefined) {
        conditions.push('b.user_id = ?')
        params.push(opts.userId)
    }

    if (q) {
        const escaped = escapeLike(q)
        conditions.push("(LOWER(b.slug) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(b.title, '')) LIKE ? ESCAPE '\\')")
        params.push(`%${escaped}%`, `%${escaped}%`)
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
    const orderBy = q
        ? `ORDER BY CASE WHEN LOWER(b.slug) = ? THEN 0 WHEN LOWER(b.slug) LIKE ? ESCAPE '\\' THEN 1 ELSE 2 END, b.hit_count DESC, b.last_accessed DESC, b.created_at DESC`
        : `ORDER BY b.hit_count DESC, b.last_accessed DESC, b.created_at DESC`

    if (q) {
        params.push(q, `${escapeLike(q)}%`)
    }
    params.push(limit)

    const { results } = await db
        .prepare(
            `SELECT b.id, b.slug, b.title, b.url, b.is_public, b.hit_count,
                    b.last_accessed, b.created_at, u.slug_prefix AS owner_handle
             FROM bookmarks b
             JOIN users u ON u.id = b.user_id
             ${where}
             ${orderBy}
             LIMIT ?`,
        )
        .bind(...params)
        .all<SlugSearchItem>()

    return results
}

function toSortedBreakdown(map: Map<string, number>, maxItems = 15): SlugReportBreakdownItem[] {
    return Array.from(map.entries())
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, maxItems)
        .map(([name, count]) => ({ name, count }))
}

/**
 * Build a click usage report for a single slug.
 * Omit userId for global admin scope. Returns null if not found or unauthorized.
 */
export async function getSlugClickReport(
    db: D1Database,
    opts: {
        slug: string
        userId?: number
        days?: number | null
        excludeBots?: boolean
        page?: number
        perPage?: number
    },
): Promise<SlugClickReport | null> {
    const slug = opts.slug.trim()
    if (!slug) return null

    const bookmarkSql =
        opts.userId !== undefined
            ? `SELECT b.id, b.slug, b.title, b.url, b.is_public, b.hit_count,
                      b.last_accessed, b.created_at, u.slug_prefix AS owner_handle
               FROM bookmarks b
               JOIN users u ON u.id = b.user_id
               WHERE LOWER(b.slug) = LOWER(?) AND b.user_id = ?
               LIMIT 1`
            : `SELECT b.id, b.slug, b.title, b.url, b.is_public, b.hit_count,
                      b.last_accessed, b.created_at, u.slug_prefix AS owner_handle
               FROM bookmarks b
               JOIN users u ON u.id = b.user_id
               WHERE LOWER(b.slug) = LOWER(?)
               LIMIT 1`

    const bookmark =
        opts.userId !== undefined
            ? await db.prepare(bookmarkSql).bind(slug, opts.userId).first<SlugSearchItem>()
            : await db.prepare(bookmarkSql).bind(slug).first<SlugSearchItem>()

    if (!bookmark) return null

    const days = opts.days && opts.days > 0 ? Math.min(Math.floor(opts.days), 3650) : null
    const excludeBots = Boolean(opts.excludeBots)
    const perPage = Math.max(1, Math.min(opts.perPage ?? 25, 100))
    const maxSample = 5000

    const dateClause = days !== null ? `AND clicked_at >= strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?)` : ''
    const baseParams: unknown[] = days !== null ? [bookmark.id, `-${days} days`] : [bookmark.id]

    const [countRes, eventsRes] = await db.batch([
        db
            .prepare(`SELECT COUNT(*) AS n FROM click_events WHERE bookmark_id = ? ${dateClause}`)
            .bind(...baseParams),
        db
            .prepare(
                `SELECT id, bookmark_id, clicked_at, referrer, user_agent
                 FROM click_events
                 WHERE bookmark_id = ? ${dateClause}
                 ORDER BY clicked_at DESC, id DESC
                 LIMIT ?`,
            )
            .bind(...baseParams, maxSample),
    ])

    const totalInRange = ((countRes.results[0] as { n: number } | undefined)?.n) ?? 0
    const rawRows = eventsRes.results as ClickEvent[]

    let humanClicks = 0
    let botClicks = 0
    const parsedAll: SlugReportEvent[] = rawRows.map((row) => {
        const ua = parseUserAgent(row.user_agent)
        if (ua.is_bot) botClicks++
        else humanClicks++
        return {
            id: row.id,
            clicked_at: row.clicked_at,
            referrer: row.referrer,
            referrer_host: extractReferrerHost(row.referrer),
            user_agent: row.user_agent,
            browser: ua.browser,
            os: ua.os,
            device: ua.device,
            is_bot: ua.is_bot,
        }
    })

    const filtered = excludeBots ? parsedAll.filter((ev) => !ev.is_bot) : parsedAll

    const dailyMap = new Map<string, SlugReportDailyItem>()
    const browserMap = new Map<string, number>()
    const osMap = new Map<string, number>()
    const deviceMap = new Map<string, number>()
    const referrerMap = new Map<string, number>()
    const nonDirectReferrers = new Set<string>()

    for (const ev of filtered) {
        const day = ev.clicked_at.slice(0, 10)
        const d = dailyMap.get(day) ?? { date: day, total: 0, humans: 0, bots: 0 }
        d.total++
        if (ev.is_bot) d.bots++
        else d.humans++
        dailyMap.set(day, d)

        browserMap.set(ev.browser, (browserMap.get(ev.browser) ?? 0) + 1)
        osMap.set(ev.os, (osMap.get(ev.os) ?? 0) + 1)
        deviceMap.set(ev.device, (deviceMap.get(ev.device) ?? 0) + 1)
        referrerMap.set(ev.referrer_host, (referrerMap.get(ev.referrer_host) ?? 0) + 1)
        if (ev.referrer_host !== 'Direct') nonDirectReferrers.add(ev.referrer_host)
    }

    const totalFiltered = filtered.length
    const totalPages = Math.max(1, Math.ceil(totalFiltered / perPage))
    const page = Math.max(1, Math.min(opts.page ?? 1, totalPages))
    const offset = (page - 1) * perPage
    const pageEvents = filtered.slice(offset, offset + perPage)

    const daily = Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date))

    return {
        bookmark,
        filters: {
            days,
            exclude_bots: excludeBots,
        },
        summary: {
            total_clicks: totalFiltered,
            all_time_hits: bookmark.hit_count,
            human_clicks: humanClicks,
            bot_clicks: botClicks,
            unique_referrers: nonDirectReferrers.size,
            first_click_at: filtered.length > 0 ? filtered[filtered.length - 1]!.clicked_at : null,
            last_click_at: filtered.length > 0 ? filtered[0]!.clicked_at : null,
            truncated: totalInRange > rawRows.length,
        },
        daily,
        browsers: toSortedBreakdown(browserMap),
        operating_systems: toSortedBreakdown(osMap),
        devices: toSortedBreakdown(deviceMap),
        referrers: toSortedBreakdown(referrerMap),
        events: pageEvents,
        pagination: {
            page,
            per_page: perPage,
            total: totalFiltered,
            total_pages: totalPages,
        },
    }
}
