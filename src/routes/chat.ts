// src/routes/chat.ts — authenticated chat API

import { Hono } from 'hono'
import type { Context } from 'hono'
import type { Env, Variables } from '../index.ts'
import {
    addChatAttachment,
    createMessage,
    getChannelBySlug,
    getChatAttachmentById,
    getMessageById,
    listChannels,
    listMessages,
    setMessageHidden,
    voteMessage,
    createAiMessage,
    trackAiRequest,
    type ChatAttachmentView,
} from '../db/chat.ts'
import { callOllama, checkRateLimit, SYSTEM_PROMPT } from '../utils/ollama.ts'

const chat = new Hono<{ Bindings: Env; Variables: Variables }>()

const MAX_CHAT_ATTACHMENTS_PER_MESSAGE = 4
const MAX_CHAT_ATTACHMENT_BYTES = 10 * 1024 * 1024 // 10 MB

const ALLOWED_MIME_TYPES = new Set([
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
    'image/avif',
    'application/pdf',
])

const EXT_TO_MIME: Record<string, string> = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.avif': 'image/avif',
    '.pdf': 'application/pdf',
}

function resolveAllowedContentType(file: File): string | null {
    const raw = (file.type || '').split(';')[0]?.toLowerCase().trim() ?? ''
    if (ALLOWED_MIME_TYPES.has(raw)) return raw
    if (raw && raw !== 'application/octet-stream') return null
    const match = (file.name || '').toLowerCase().match(/\.[a-z0-9]+$/)
    if (!match) return null
    return EXT_TO_MIME[match[0]] ?? null
}

function sanitizeFilename(raw: string): string {
    const base = (raw || 'attachment')
        .replace(/[/\\]/g, '_')
        .replace(/[\x00-\x1f\x7f"]/g, '')
        .trim()
    return (base || 'attachment').slice(0, 120)
}

function requireAdmin(c: Context<{ Bindings: Env; Variables: Variables }>) {
    const user = c.get('user')
    if (user.is_admin !== 1) {
        return c.json({ error: 'Forbidden' }, 403)
    }
    return null
}

chat.get('/channels', async (c) => {
    const channels = await listChannels(c.env.DB)
    return c.json({ data: channels })
})

chat.get('/messages', async (c) => {
    const user = c.get('user')
    const channelSlug = c.req.query('channel')?.trim() || 'general'
    const sortQuery = c.req.query('sort')?.trim()
    const sort = sortQuery === 'popularity' || sortQuery === 'relevance' ? sortQuery : 'date'
    const q = c.req.query('q')?.trim() ?? ''
    const limit = Math.min(Math.max(parseInt(c.req.query('limit') ?? '50', 10) || 50, 1), 100)
    const offset = Math.max(parseInt(c.req.query('offset') ?? '0', 10) || 0, 0)
    const before_id = c.req.query('before_id') ? parseInt(c.req.query('before_id')!, 10) : undefined

    const channel = await getChannelBySlug(c.env.DB, channelSlug)
    if (!channel) return c.json({ error: 'Channel not found' }, 404)

    const result = await listMessages(c.env.DB, {
        channel_slug: channelSlug,
        user_id: user.id,
        sort,
        q,
        limit,
        offset,
        before_id,
    })

    return c.json({
        data: result.messages,
        meta: {
            channel: channel.slug,
            total: result.total,
            limit,
            offset,
            before_id,
            sort,
            q,
        },
    })
})

chat.post('/messages', async (c) => {
    const user = c.get('user')

    let channel_slug = ''
    let content = ''
    let parent_id: number | null = null
    const files: File[] = []

    const reqContentType = (c.req.header('content-type') || '').toLowerCase()
    if (reqContentType.includes('multipart/form-data')) {
        let form: FormData
        try { form = await c.req.formData() } catch { return c.json({ error: 'Invalid multipart body' }, 400) }

        const slugRaw = form.get('channel_slug')
        const contentRaw = form.get('content')
        const parentRaw = form.get('parent_id')
        channel_slug = typeof slugRaw === 'string' ? slugRaw.trim() : ''
        content = typeof contentRaw === 'string' ? contentRaw.trim() : ''
        if (typeof parentRaw === 'string' && parentRaw.trim()) {
            const parsed = parseInt(parentRaw.trim(), 10)
            if (Number.isInteger(parsed) && parsed > 0) parent_id = parsed
        }

        for (const entry of [...form.getAll('files'), ...form.getAll('file')] as unknown[]) {
            if (entry instanceof File && entry.size > 0) {
                files.push(entry)
            }
        }
    } else {
        let body: unknown
        try { body = await c.req.json() } catch { return c.json({ error: 'Invalid JSON body' }, 400) }
        if (typeof body !== 'object' || body === null) return c.json({ error: 'Invalid body' }, 400)

        const payload = body as Record<string, unknown>
        channel_slug = typeof payload.channel_slug === 'string' ? payload.channel_slug.trim() : ''
        content = typeof payload.content === 'string' ? payload.content.trim() : ''
        parent_id = typeof payload.parent_id === 'number' ? payload.parent_id : null
    }

    if (!channel_slug) return c.json({ error: 'channel_slug is required' }, 400)
    if (content.length === 0 && files.length === 0) {
        return c.json({ error: 'Message content or at least one attachment is required' }, 400)
    }
    if (content.length > 4000) return c.json({ error: 'content too long (max 4000 chars)' }, 400)
    if (files.length > MAX_CHAT_ATTACHMENTS_PER_MESSAGE) {
        return c.json({ error: `Maximum ${MAX_CHAT_ATTACHMENTS_PER_MESSAGE} attachments per message` }, 400)
    }

    // Validate attachments before creating the message or writing to R2
    const validatedFiles: Array<{ file: File; filename: string; contentType: string }> = []
    if (files.length > 0) {
        if (!c.env.ATTACHMENTS) {
            return c.json({ error: 'Attachments storage is not configured' }, 500)
        }
        for (const file of files) {
            if (file.size > MAX_CHAT_ATTACHMENT_BYTES) {
                return c.json({ error: `"${file.name || 'file'}" exceeds the 10 MB limit` }, 400)
            }
            const contentType = resolveAllowedContentType(file)
            if (!contentType) {
                return c.json({ error: 'Only images (JPEG, PNG, WebP, GIF, AVIF) and PDFs are supported' }, 400)
            }
            validatedFiles.push({
                file,
                filename: sanitizeFilename(file.name),
                contentType,
            })
        }
    }

    const channel = await getChannelBySlug(c.env.DB, channel_slug)
    if (!channel) return c.json({ error: 'Channel not found' }, 404)

    const uploadedKeys: string[] = []
    try {
        const id = await createMessage(c.env.DB, {
            channel_id: channel.id,
            user_id: user.id,
            parent_id,
            content,
            has_attachments: validatedFiles.length > 0,
        })

        const createdAttachments: ChatAttachmentView[] = []
        for (const item of validatedFiles) {
            const r2Key = `chat/${channel.id}/${id}/${Date.now()}-${crypto.randomUUID()}-${item.filename}`
            await c.env.ATTACHMENTS!.put(r2Key, item.file.stream(), {
                httpMetadata: { contentType: item.contentType },
                customMetadata: {
                    chatId: String(id),
                    channelId: String(channel.id),
                    userId: String(user.id),
                    filename: item.filename,
                },
            })
            uploadedKeys.push(r2Key)

            const att = await addChatAttachment(c.env.DB, {
                chat_id: id,
                user_id: user.id,
                filename: item.filename,
                content_type: item.contentType,
                size: item.file.size,
                r2_key: r2Key,
            })
            createdAttachments.push(att)
        }

        const created = await getMessageById(c.env.DB, id)
        if (!created) return c.json({ error: 'Failed to load created message' }, 500)

        // Trigger AI response for #ai channel (fire-and-forget) when there is text content
        if (channel.slug === 'ai' && content.length > 0) {
            c.executionCtx.waitUntil(
                (async () => {
                    try {
                        // Check rate limit
                        if (!checkRateLimit(String(user.id))) {
                            await trackAiRequest(c.env.DB, {
                                channel_id: channel.id,
                                message_id: id,
                                user_id: user.id,
                                status: 'error',
                                error_message: 'Rate limit exceeded (max 6 requests per minute)',
                            })
                            return
                        }

                        // Call Ollama
                        console.log(`Calling Ollama for user ${user.id} message ${id}...`)
                        const ollamaResult = await callOllama(c.env, content, SYSTEM_PROMPT)

                        if (!ollamaResult.success) {
                            await trackAiRequest(c.env.DB, {
                                channel_id: channel.id,
                                message_id: id,
                                user_id: user.id,
                                status: 'error',
                                response_time_ms: ollamaResult.duration,
                                error_message: ollamaResult.error,
                            })
                            return
                        }

                        // Create AI message as a reply
                        const aiMessageId = await createAiMessage(c.env.DB, {
                            channel_id: channel.id,
                            parent_id: id,
                            content: ollamaResult.response || '(No response)',
                        })

                        // Track successful request
                        await trackAiRequest(c.env.DB, {
                            channel_id: channel.id,
                            message_id: id,
                            user_id: user.id,
                            ai_message_id: aiMessageId,
                            status: 'success',
                            response_time_ms: ollamaResult.duration,
                        })
                    } catch (err) {
                        // Log error but don't throw — fire-and-forget should not block the response
                        console.error('AI processing error:', err)
                        await trackAiRequest(c.env.DB, {
                            channel_id: channel.id,
                            message_id: id,
                            user_id: user.id,
                            status: 'error',
                            error_message: err instanceof Error ? err.message : String(err),
                        }).catch(() => null)
                    }
                })(),
            )
        }

        return c.json({
            data: {
                ...created,
                user_vote: 0,
                upvoters: [],
                downvoters: [],
                attachments: createdAttachments,
                replies: [],
            },
        }, 201)
    } catch (err) {
        if (uploadedKeys.length > 0 && c.env.ATTACHMENTS) {
            await Promise.allSettled(uploadedKeys.map((k) => c.env.ATTACHMENTS!.delete(k)))
        }
        return c.json({ error: (err as Error).message }, 400)
    }
})

chat.get('/attachments/:id', async (c) => {
    const user = c.get('user')
    const id = parseInt(c.req.param('id') ?? '', 10)
    if (!Number.isInteger(id) || id < 1) return c.json({ error: 'Invalid attachment id' }, 400)

    if (!c.env.ATTACHMENTS) {
        return c.json({ error: 'Attachments storage is not configured' }, 500)
    }

    const att = await getChatAttachmentById(c.env.DB, id)
    if (!att) return c.json({ error: 'Attachment not found' }, 404)
    if (att.chat_is_hidden === 1 && user.is_admin !== 1) {
        return c.json({ error: 'Attachment not found' }, 404)
    }

    const object = await c.env.ATTACHMENTS.get(att.r2_key)
    if (!object || !object.body) return c.json({ error: 'Attachment payload missing' }, 404)

    const forceDownload = c.req.query('download') === '1'
    const safeFilename = sanitizeFilename(att.filename)
    const isPdf = (att.content_type || '').toLowerCase().includes('pdf')
    c.header('Content-Type', att.content_type || 'application/octet-stream')
    c.header('Content-Length', String(att.size ?? 0))
    c.header('Content-Disposition', `${forceDownload ? 'attachment' : 'inline'}; filename="${safeFilename}"`)
    c.header('Cache-Control', isPdf || forceDownload ? 'no-store' : 'private, max-age=86400')
    c.header('X-Content-Type-Options', 'nosniff')
    return c.body(object.body)
})

chat.post('/messages/:id/vote', async (c) => {
    const user = c.get('user')
    const id = parseInt(c.req.param('id') ?? '', 10)
    if (!Number.isInteger(id) || id < 1) return c.json({ error: 'Invalid message id' }, 400)

    let body: unknown
    try { body = await c.req.json() } catch { return c.json({ error: 'Invalid JSON body' }, 400) }
    if (typeof body !== 'object' || body === null) return c.json({ error: 'Invalid body' }, 400)

    const voteRaw = (body as Record<string, unknown>).vote
    if (voteRaw !== 1 && voteRaw !== -1) return c.json({ error: 'vote must be 1 or -1' }, 400)

    const updated = await voteMessage(c.env.DB, { chat_id: id, user_id: user.id, vote: voteRaw })
    if (!updated) return c.json({ error: 'Message not found' }, 404)

    return c.json({ data: updated })
})

chat.patch('/messages/:id/moderate', async (c) => {
    const deny = requireAdmin(c)
    if (deny) return deny

    const id = parseInt(c.req.param('id') ?? '', 10)
    if (!Number.isInteger(id) || id < 1) return c.json({ error: 'Invalid message id' }, 400)

    let body: unknown
    try { body = await c.req.json() } catch { return c.json({ error: 'Invalid JSON body' }, 400) }
    if (typeof body !== 'object' || body === null) return c.json({ error: 'Invalid body' }, 400)

    const is_hidden = (body as Record<string, unknown>).is_hidden
    if (is_hidden !== true && is_hidden !== false) return c.json({ error: 'is_hidden must be true or false' }, 400)

    const ok = await setMessageHidden(c.env.DB, { chat_id: id, is_hidden })
    if (!ok) return c.json({ error: 'Message not found' }, 404)

    return c.json({ ok: true, id, is_hidden })
})

export default chat
