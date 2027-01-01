// src/db/chat.ts — D1 helper functions for chat channels/messages

import { toFtsQuery } from '../utils/search.ts'
import type { ChatChannel } from './types.ts'

export type ChatAttachmentView = {
    id: number
    chat_id: number
    filename: string
    content_type: string
    size: number
    url: string
    download_url: string
    created_at: string
}

export type ChatMessageView = {
    id: number
    channel_id: number
    channel_slug: string
    user_id: number
    parent_id: number | null
    content: string
    upvotes: number
    downvotes: number
    upvoters: string[]
    downvoters: string[]
    reported: number
    is_hidden: number
    created_at: string
    user_full_name: string | null
    user_slug_prefix: string
    user_is_admin: number
    user_vote: -1 | 0 | 1
    attachments: ChatAttachmentView[]
    replies: ChatMessageView[]
}

type RawMessageRow = {
    id: number
    channel_id: number
    channel_slug: string
    user_id: number
    parent_id: number | null
    content: string
    upvotes: number
    downvotes: number
    reported: number
    is_hidden: number
    created_at: string
    user_full_name: string | null
    user_slug_prefix: string
    user_is_admin: number
    user_vote: -1 | 0 | 1 | null
    relevance_score?: number
}

export async function listChannels(db: D1Database): Promise<ChatChannel[]> {
    const result = await db
        .prepare('SELECT * FROM channels ORDER BY name ASC')
        .all<ChatChannel>()
    return result.results
}

export async function getChannelBySlug(db: D1Database, slug: string): Promise<ChatChannel | null> {
    const row = await db
        .prepare('SELECT * FROM channels WHERE slug = ? LIMIT 1')
        .bind(slug)
        .first<ChatChannel>()
    return row ?? null
}

export async function createMessage(db: D1Database, input: {
    channel_id: number
    user_id: number
    parent_id?: number | null
    content: string
    has_attachments?: boolean
}): Promise<number> {
    const content = input.content.trim()
    if (content.length === 0 && !input.has_attachments) throw new Error('Message content is required')

    if (input.parent_id) {
        const parent = await db
            .prepare('SELECT id, channel_id, parent_id FROM chats WHERE id = ? LIMIT 1')
            .bind(input.parent_id)
            .first<{ id: number; channel_id: number; parent_id: number | null }>()

        if (!parent) throw new Error('Parent message not found')
        if (parent.channel_id !== input.channel_id) throw new Error('Parent is in a different channel')
        if (parent.parent_id !== null) throw new Error('Replies can only be one level deep')
    }

    const result = await db
        .prepare(
            `INSERT INTO chats (channel_id, user_id, parent_id, content)
             VALUES (?, ?, ?, ?)`
        )
        .bind(input.channel_id, input.user_id, input.parent_id ?? null, content)
        .run()

    return Number(result.meta.last_row_id)
}

export async function getMessageById(db: D1Database, id: number): Promise<RawMessageRow | null> {
    const row = await db
        .prepare(
            `SELECT c.id, c.channel_id, ch.slug AS channel_slug, c.user_id, c.parent_id, c.content,
                    c.upvotes, c.downvotes, c.reported, c.is_hidden, c.created_at,
                    CASE WHEN u.slug_prefix = 'lumin-ai' OR (ch.slug = 'ai' AND c.user_id = 1 AND c.parent_id IS NOT NULL) THEN 'Lumin AI' ELSE u.full_name END AS user_full_name,
                    CASE WHEN u.slug_prefix = 'lumin-ai' OR (ch.slug = 'ai' AND c.user_id = 1 AND c.parent_id IS NOT NULL) THEN 'lumin-ai' ELSE u.slug_prefix END AS user_slug_prefix,
                    u.is_admin AS user_is_admin,
                    0 AS user_vote
             FROM chats c
             JOIN channels ch ON ch.id = c.channel_id
             JOIN users u ON u.id = c.user_id
             WHERE c.id = ?
             LIMIT 1`
        )
        .bind(id)
        .first<RawMessageRow>()

    return row ?? null
}

// Helper to fetch voter names for messages
async function getVotersForMessages(
    db: D1Database,
    messageIds: number[],
): Promise<Map<number, { upvoters: string[]; downvoters: string[] }>> {
    if (messageIds.length === 0) return new Map()

    const placeholders = messageIds.map(() => '?').join(',')
    const result = await db
        .prepare(
            `SELECT cv.chat_id, cv.vote, u.full_name, u.slug_prefix
             FROM chat_votes cv
             JOIN users u ON u.id = cv.user_id
             WHERE cv.chat_id IN (${placeholders})
             ORDER BY cv.created_at ASC`
        )
        .bind(...messageIds)
        .all<{ chat_id: number; vote: -1 | 1; full_name: string | null; slug_prefix: string }>()

    const voters = new Map<number, { upvoters: string[]; downvoters: string[] }>()

    for (const messageId of messageIds) {
        voters.set(messageId, { upvoters: [], downvoters: [] })
    }

    for (const row of result.results) {
        const entry = voters.get(row.chat_id)
        if (entry) {
            const voterName = row.full_name || row.slug_prefix
            if (row.vote === 1) {
                entry.upvoters.push(voterName)
            } else if (row.vote === -1) {
                entry.downvoters.push(voterName)
            }
        }
    }

    return voters
}

type RawChatAttachmentRow = {
    id: number
    chat_id: number
    user_id: number
    filename: string
    content_type: string
    size: number
    r2_key: string
    created_at: string
    chat_is_hidden?: number
}

function toAttachmentView(row: RawChatAttachmentRow): ChatAttachmentView {
    return {
        id: row.id,
        chat_id: row.chat_id,
        filename: row.filename,
        content_type: row.content_type,
        size: row.size,
        url: `/api/chat/attachments/${row.id}?inline=1`,
        download_url: `/api/chat/attachments/${row.id}?download=1`,
        created_at: row.created_at,
    }
}

export async function addChatAttachment(db: D1Database, input: {
    chat_id: number
    user_id: number
    filename: string
    content_type: string
    size: number
    r2_key: string
}): Promise<ChatAttachmentView> {
    const result = await db
        .prepare(
            `INSERT INTO chat_attachments (chat_id, user_id, filename, content_type, size, r2_key)
             VALUES (?, ?, ?, ?, ?, ?)`
        )
        .bind(input.chat_id, input.user_id, input.filename, input.content_type, input.size, input.r2_key)
        .run()

    const id = Number(result.meta.last_row_id)
    const row = await db
        .prepare('SELECT id, chat_id, user_id, filename, content_type, size, r2_key, created_at FROM chat_attachments WHERE id = ? LIMIT 1')
        .bind(id)
        .first<RawChatAttachmentRow>()

    if (!row) throw new Error('Failed to load created chat attachment')
    return toAttachmentView(row)
}

export async function getChatAttachmentById(db: D1Database, id: number): Promise<RawChatAttachmentRow | null> {
    const row = await db
        .prepare(
            `SELECT a.id, a.chat_id, a.user_id, a.filename, a.content_type, a.size, a.r2_key, a.created_at,
                    c.is_hidden AS chat_is_hidden
             FROM chat_attachments a
             JOIN chats c ON c.id = a.chat_id
             WHERE a.id = ?
             LIMIT 1`
        )
        .bind(id)
        .first<RawChatAttachmentRow>()
    return row ?? null
}

async function getAttachmentsForMessages(
    db: D1Database,
    messageIds: number[],
): Promise<Map<number, ChatAttachmentView[]>> {
    if (messageIds.length === 0) return new Map()

    const placeholders = messageIds.map(() => '?').join(',')
    const result = await db
        .prepare(
            `SELECT id, chat_id, user_id, filename, content_type, size, r2_key, created_at
             FROM chat_attachments
             WHERE chat_id IN (${placeholders})
             ORDER BY id ASC`
        )
        .bind(...messageIds)
        .all<RawChatAttachmentRow>()

    const map = new Map<number, ChatAttachmentView[]>()
    for (const row of result.results) {
        const arr = map.get(row.chat_id) ?? []
        arr.push(toAttachmentView(row))
        map.set(row.chat_id, arr)
    }
    return map
}

export async function listMessages(
    db: D1Database,
    opts: {
        channel_slug: string
        user_id: number
        sort?: 'date' | 'popularity' | 'relevance'
        q?: string
        limit?: number
        offset?: number
        before_id?: number
        include_hidden?: boolean
    },
): Promise<{ messages: ChatMessageView[]; total: number }> {
    const sort = opts.sort ?? 'date'
    const q = opts.q?.trim() ?? ''
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 100)
    const offset = Math.max(opts.offset ?? 0, 0)

    const filters: string[] = ['ch.slug = ?', 'c.parent_id IS NULL']
    const bindings: (string | number)[] = [opts.channel_slug]

    if (!opts.include_hidden) {
        filters.push('c.is_hidden = 0')
    }

    // Cursor-based pagination: before_id means load older messages
    if (opts.before_id) {
        filters.push('c.id < ?')
        bindings.push(opts.before_id)
    }

    let from = 'FROM chats c JOIN channels ch ON ch.id = c.channel_id JOIN users u ON u.id = c.user_id'
    let selectRank = ''
    if (q.length > 0) {
        from += ' JOIN chats_fts ON chats_fts.rowid = c.id'
        filters.push('chats_fts MATCH ?')
        bindings.push(toFtsQuery(q) ?? q)
    }

    if (sort === 'relevance' && q.length > 0) {
        selectRank = ', bm25(chats_fts) AS relevance_score'
    }

    const where = filters.join(' AND ')

    // For initial load (no before_id), load newest first. Otherwise, load oldest first in cursor range.
    let orderBy = opts.before_id ? 'c.id DESC' : 'c.id DESC'
    if (sort === 'popularity') {
        orderBy = opts.before_id
            ? '(c.upvotes - c.downvotes) DESC, c.id DESC'
            : '(c.upvotes - c.downvotes) DESC, c.id DESC'
    }
    if (sort === 'relevance') {
        orderBy = q.length > 0
            ? 'relevance_score ASC, (c.upvotes - c.downvotes) DESC, c.id DESC'
            : '(c.upvotes - c.downvotes) DESC, c.id DESC'
    }

    const listSql = `
        SELECT c.id, c.channel_id, ch.slug AS channel_slug, c.user_id, c.parent_id, c.content,
               c.upvotes, c.downvotes, c.reported, c.is_hidden, c.created_at,
               CASE WHEN u.slug_prefix = 'lumin-ai' THEN 'Lumin AI' ELSE u.full_name END AS user_full_name,
               CASE WHEN u.slug_prefix = 'lumin-ai' THEN 'lumin-ai' ELSE u.slug_prefix END AS user_slug_prefix,
               u.is_admin AS user_is_admin,
               COALESCE(cv.vote, 0) AS user_vote
               ${selectRank}
        ${from}
        LEFT JOIN chat_votes cv ON cv.chat_id = c.id AND cv.user_id = ?
        WHERE ${where}
        ORDER BY ${orderBy}
        LIMIT ?`

    const countSql = `
        SELECT COUNT(*) AS cnt
        ${from}
        WHERE ${where}`

    const [listResult, countRow] = await Promise.all([
        db.prepare(listSql).bind(opts.user_id, ...bindings, limit).all<RawMessageRow>(),
        db.prepare(countSql).bind(...bindings).first<{ cnt: number }>(),
    ])

    const topRows = listResult.results
        .map((r) => ({
            ...r,
            user_vote: r.user_vote ?? 0,
            upvoters: [] as string[],
            downvoters: [] as string[],
            attachments: [] as ChatAttachmentView[],
            replies: [] as ChatMessageView[],
        }))
        .reverse() // Reverse so they display oldest-to-newest

    if (topRows.length === 0) {
        return { messages: [], total: countRow?.cnt ?? 0 }
    }

    const parentIds = topRows.map((r) => r.id)
    const placeholders = parentIds.map(() => '?').join(',')

    const repliesResult = await db
        .prepare(
            `SELECT c.id, c.channel_id, ch.slug AS channel_slug, c.user_id, c.parent_id, c.content,
                    c.upvotes, c.downvotes, c.reported, c.is_hidden, c.created_at,
                    CASE WHEN u.slug_prefix = 'lumin-ai' OR (ch.slug = 'ai' AND c.user_id = 1) THEN 'Lumin AI' ELSE u.full_name END AS user_full_name,
                    CASE WHEN u.slug_prefix = 'lumin-ai' OR (ch.slug = 'ai' AND c.user_id = 1) THEN 'lumin-ai' ELSE u.slug_prefix END AS user_slug_prefix,
                    u.is_admin AS user_is_admin,
                    COALESCE(cv.vote, 0) AS user_vote
             FROM chats c
             JOIN channels ch ON ch.id = c.channel_id
             JOIN users u ON u.id = c.user_id
             LEFT JOIN chat_votes cv ON cv.chat_id = c.id AND cv.user_id = ?
             WHERE c.parent_id IN (${placeholders})
               ${opts.include_hidden ? '' : 'AND c.is_hidden = 0'}
             ORDER BY c.created_at ASC`
        )
        .bind(opts.user_id, ...parentIds)
        .all<RawMessageRow>()

    const byParent = new Map<number, ChatMessageView[]>()
    for (const row of repliesResult.results) {
        if (!row.parent_id) continue
        const arr = byParent.get(row.parent_id) ?? []
        arr.push({ ...row, user_vote: row.user_vote ?? 0, upvoters: [], downvoters: [], attachments: [], replies: [] })
        byParent.set(row.parent_id, arr)
    }

    // Fetch all message IDs (top-level and replies) to get voter names and attachments
    const allMessageIds = [
        ...topRows.map((r) => r.id),
        ...repliesResult.results.map((r) => r.id),
    ]
    const [votersMap, attachmentsMap] = await Promise.all([
        getVotersForMessages(db, allMessageIds),
        getAttachmentsForMessages(db, allMessageIds),
    ])

    const messages = topRows.map((row) => {
        const voters = votersMap.get(row.id) ?? { upvoters: [], downvoters: [] }
        const attachments = attachmentsMap.get(row.id) ?? []
        const replies = (byParent.get(row.id) ?? []).map((reply) => {
            const replyVoters = votersMap.get(reply.id) ?? { upvoters: [], downvoters: [] }
            const replyAttachments = attachmentsMap.get(reply.id) ?? []
            return { ...reply, ...replyVoters, attachments: replyAttachments }
        })
        return {
            ...row,
            ...voters,
            attachments,
            replies,
        }
    })

    return {
        messages,
        total: countRow?.cnt ?? 0,
    }
}

export async function voteMessage(db: D1Database, input: {
    chat_id: number
    user_id: number
    vote: -1 | 1
}): Promise<{ upvotes: number; downvotes: number; user_vote: -1 | 0 | 1 } | null> {
    const chat = await db
        .prepare('SELECT id FROM chats WHERE id = ? LIMIT 1')
        .bind(input.chat_id)
        .first<{ id: number }>()
    if (!chat) return null

    const existing = await db
        .prepare('SELECT id, vote FROM chat_votes WHERE chat_id = ? AND user_id = ? LIMIT 1')
        .bind(input.chat_id, input.user_id)
        .first<{ id: number; vote: -1 | 1 }>()

    if (!existing) {
        await db.batch([
            db.prepare('INSERT INTO chat_votes (chat_id, user_id, vote) VALUES (?, ?, ?)')
                .bind(input.chat_id, input.user_id, input.vote),
            input.vote === 1
                ? db.prepare('UPDATE chats SET upvotes = upvotes + 1 WHERE id = ?').bind(input.chat_id)
                : db.prepare('UPDATE chats SET downvotes = downvotes + 1 WHERE id = ?').bind(input.chat_id),
        ])
    } else if (existing.vote !== input.vote) {
        await db.batch([
            db.prepare('UPDATE chat_votes SET vote = ? WHERE id = ?').bind(input.vote, existing.id),
            input.vote === 1
                ? db.prepare('UPDATE chats SET upvotes = upvotes + 1, downvotes = MAX(downvotes - 1, 0) WHERE id = ?').bind(input.chat_id)
                : db.prepare('UPDATE chats SET downvotes = downvotes + 1, upvotes = MAX(upvotes - 1, 0) WHERE id = ?').bind(input.chat_id),
        ])
    }

    const summary = await db
        .prepare(
            `SELECT c.upvotes, c.downvotes, COALESCE(cv.vote, 0) AS user_vote
             FROM chats c
             LEFT JOIN chat_votes cv ON cv.chat_id = c.id AND cv.user_id = ?
             WHERE c.id = ?
             LIMIT 1`
        )
        .bind(input.user_id, input.chat_id)
        .first<{ upvotes: number; downvotes: number; user_vote: -1 | 0 | 1 }>()

    return summary ?? null
}

export async function setMessageHidden(db: D1Database, input: { chat_id: number; is_hidden: boolean }): Promise<boolean> {
    const result = await db
        .prepare('UPDATE chats SET is_hidden = ? WHERE id = ?')
        .bind(input.is_hidden ? 1 : 0, input.chat_id)
        .run()
    return (result.meta.changes ?? 0) > 0
}

const AI_USER_SLUG = 'lumin-ai'
const AI_USER_TOKEN_HASH = 'system:lumin-ai:disabled'

async function ensureAiUserId(db: D1Database): Promise<number> {
    const existing = await db
        .prepare('SELECT id FROM users WHERE slug_prefix = ? LIMIT 1')
        .bind(AI_USER_SLUG)
        .first<{ id: number }>()
    if (existing) return existing.id

    await db
        .prepare(
            `INSERT OR IGNORE INTO users (token_hash, slug_prefix, full_name, is_admin)
             VALUES (?, ?, 'Lumin AI', 0)`
        )
        .bind(AI_USER_TOKEN_HASH, AI_USER_SLUG)
        .run()

    const created = await db
        .prepare('SELECT id FROM users WHERE slug_prefix = ? LIMIT 1')
        .bind(AI_USER_SLUG)
        .first<{ id: number }>()
    if (!created) throw new Error('Failed to ensure Lumin AI system user')
    return created.id
}

export async function createAiMessage(db: D1Database, input: {
    channel_id: number
    parent_id: number
    content: string
}): Promise<number> {
    const content = input.content.trim()
    if (content.length === 0) throw new Error('AI message content is required')

    // Verify parent message exists
    const parent = await db
        .prepare('SELECT id, channel_id FROM chats WHERE id = ? LIMIT 1')
        .bind(input.parent_id)
        .first<{ id: number; channel_id: number }>()

    if (!parent) throw new Error('Parent message not found')
    if (parent.channel_id !== input.channel_id) throw new Error('Parent is in a different channel')

    const aiUserId = await ensureAiUserId(db)

    // Create AI message as a reply to the user's message under the dedicated lumin-ai user
    const result = await db
        .prepare(
            `INSERT INTO chats (channel_id, user_id, parent_id, content)
             VALUES (?, ?, ?, ?)`
        )
        .bind(input.channel_id, aiUserId, input.parent_id, content)
        .run()

    return Number(result.meta.last_row_id)
}

export async function trackAiRequest(db: D1Database, input: {
    channel_id: number
    message_id: number
    user_id: number
    ai_message_id?: number | null
    status: 'pending' | 'success' | 'timeout' | 'error'
    response_time_ms?: number
    error_message?: string
}): Promise<number> {
    const result = await db
        .prepare(
            `INSERT INTO ai_requests (channel_id, message_id, user_id, ai_message_id, status, response_time_ms, error_message)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
            input.channel_id,
            input.message_id,
            input.user_id,
            input.ai_message_id ?? null,
            input.status,
            input.response_time_ms ?? null,
            input.error_message ?? null,
        )
        .run()

    return Number(result.meta.last_row_id)
}
