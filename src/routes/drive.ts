import { Hono } from 'hono'
import type { Env, Variables } from '../index.ts'
import { authMiddleware } from '../middleware/authMiddleware.ts'
import {
    createAttachmentForUser,
    createDriveFile,
    createDriveFolder,
    getDriveAttachmentInfoByAttachmentId,
    getDriveAttachmentInfoByDriveItemId,
    getDriveDownloadRecord,
    getDriveItemById,
    listDriveAttachPickerItems,
    listAttachmentShelf,
    listDriveChildren,
    patchDriveItem,
    searchAttachmentShelf,
    searchDriveItems,
    softDeleteDriveItem,
    updateDriveAttachmentInspectorByAttachmentId,
    updateDriveAttachmentInspectorByDriveItemId,
} from '../db/drive.ts'
import { appendAttachmentMarkdownToNote } from '../db/notes.ts'
import {
    createDriveDownloadToken,
    getTokenSecret,
    verifyDriveDownloadToken,
} from '../utils/attachmentTokens.ts'
import { purgeCache } from '../utils/cdn.ts'

const drive = new Hono<{ Bindings: Env; Variables: Variables }>()

const MAX_DRIVE_UPLOAD_BYTES = 100 * 1024 * 1024

function parseJsonArrayField(raw: string | null | undefined): string[] {
    if (typeof raw !== 'string' || !raw.trim()) return []
    try {
        const parsed = JSON.parse(raw)
        return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : []
    } catch {
        return []
    }
}

function serializeDriveAttachmentInfo(info: Awaited<ReturnType<typeof getDriveAttachmentInfoByAttachmentId>>) {
    if (!info) return null
    return {
        ...info,
        tag_list: parseJsonArrayField(info.tag_list),
        ai_tags: parseJsonArrayField(info.ai_tags),
    }
}

type UploadFileLike = {
    name: string
    type: string
    size: number
    stream: () => ReadableStream
}

function isUploadFileLike(value: unknown): value is UploadFileLike {
    return Boolean(
        value
        && typeof value === 'object'
        && typeof (value as UploadFileLike).name === 'string'
        && typeof (value as UploadFileLike).type === 'string'
        && typeof (value as UploadFileLike).size === 'number'
        && typeof (value as UploadFileLike).stream === 'function',
    )
}

function sanitizeFilename(filename: string): string {
    const cleaned = filename
        .replace(/[\\/]/g, '-')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 180)
    return cleaned || 'file'
}

function escapeMarkdownLabel(value: string): string {
    return value.replace(/\\/g, '\\\\').replace(/\]/g, '\\]')
}

// Content-types that are safe to render inline in a browser (raster images).
// Deliberately excludes image/svg+xml — SVGs can embed <script> and would
// execute in the viewer's session if rendered inline. Anything not in this
// list is always served/embedded as a plain link (attachment disposition),
// regardless of what the client requests, no matter what content-type the
// uploader claimed. Drive intentionally accepts any file type for storage —
// this only gates what may be rendered inline, not what may be uploaded.
const INLINE_SAFE_IMAGE_TYPES = new Set([
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/gif',
    'image/avif',
])

// Content-types safe to stream inline inside the Drive lightbox (raster images,
// PDFs, and standard audio/video formats). Still excludes SVG, HTML, JS, XML, etc.
const INLINE_SAFE_PREVIEW_TYPES = new Set([
    ...INLINE_SAFE_IMAGE_TYPES,
    'application/pdf',
    'audio/mpeg',
    'audio/mp4',
    'audio/x-m4a',
    'audio/ogg',
    'audio/wav',
    'audio/webm',
    'audio/aac',
    'audio/flac',
    'video/mp4',
    'video/webm',
    'video/ogg',
    'video/quicktime',
])

function isInlineSafeImageType(contentType: string): boolean {
    return INLINE_SAFE_IMAGE_TYPES.has(contentType.toLowerCase().trim())
}

function isInlineSafePreviewType(contentType: string): boolean {
    const base = contentType.split(';')[0]?.toLowerCase().trim() ?? ''
    return INLINE_SAFE_PREVIEW_TYPES.has(base)
}

function buildDriveAttachmentMarkdown(filename: string, contentType: string, url: string): string {
    const label = escapeMarkdownLabel(filename || 'file')
    if (isInlineSafeImageType(contentType)) {
        return `![${label}](${url})`
    }
    return `📄 [${label}](${url})`
}

function buildNoteAttachmentPermalink(baseUrl: string, attachmentSlug: string): string {
    return new URL(`/api/notes/attachments/p/${attachmentSlug}`, baseUrl).toString()
}

function parseParentIdParam(raw: string | null | undefined): number | null {
    if (typeof raw !== 'string') return null
    const trimmed = raw.trim().toLowerCase()
    if (!trimmed || trimmed === 'root' || trimmed === 'null') return null
    const parsed = parseInt(trimmed, 10)
    if (!Number.isInteger(parsed) || parsed < 1) throw new Error('Invalid parent_id')
    return parsed
}

// Signed download endpoint (token-auth only)
drive.get('/download', async (c) => {
    const token = c.req.query('t')?.trim() ?? ''
    if (!token) return c.json({ error: 'Unauthorized' }, 401)
    if (!c.env.ATTACHMENTS) return c.json({ error: 'Attachments storage is not configured' }, 500)

    const tokenSecret = getTokenSecret(c.env.TOKEN_SECRET)
    if (!tokenSecret) return c.json({ error: 'Attachment signing is not configured' }, 500)

    const parsed = await verifyDriveDownloadToken(tokenSecret, token)
    if (!parsed) return c.json({ error: 'Unauthorized' }, 401)

    const item = await getDriveDownloadRecord(c.env.DB, parsed.userId, parsed.driveItemId)
    if (!item) return c.json({ error: 'File not found' }, 404)

    const object = await c.env.ATTACHMENTS.get(item.url)
    if (!object || !object.body) return c.json({ error: 'Attachment payload missing' }, 404)

    // Only ever render known-safe preview types inline (raster images, PDF, audio,
    // video); everything else (including SVG and HTML) is always forced to download.
    const inline = c.req.query('inline') === '1' && isInlineSafePreviewType(item.content_type || '')
    const safeFilename = (item.filename || 'download').replace(/"/g, '')

    c.header('Content-Type', item.content_type || 'application/octet-stream')
    c.header('Content-Length', String(item.size ?? 0))
    c.header('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${safeFilename}"`)
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('Cache-Control', 'no-store')
    return c.body(object.body)
})

drive.use('*', authMiddleware)

drive.get('/tree', async (c) => {
    const user = c.get('user')
    const parentRaw = c.req.query('parent_id')?.trim()

    if (parentRaw === 'attachments') {
        const items = await listAttachmentShelf(c.env.DB, user.id)
        return c.json({
            data: items.map((item) => ({
                source: 'attachment',
                attachment_id: item.attachment_id,
                drive_item_id: item.linked_drive_item_id,
                kind: 'file',
                display_name: item.filename,
                content_type: item.content_type,
                size: item.size,
                created_at: item.created_at,
                attachment_slug: item.attachment_slug,
                tag_list: parseJsonArrayField(item.tag_list),
                summary: item.summary,
                ai_tags: parseJsonArrayField(item.ai_tags),
                ai_summary: item.ai_summary,
                note_ref_count: item.note_ref_count,
                is_attached_to_note: item.note_ref_count > 0 ? 1 : 0,
            })),
            parent_id: 'attachments',
        })
    }

    let parentId: number | null
    try {
        parentId = parseParentIdParam(parentRaw)
    } catch (err) {
        return c.json({ error: (err as Error).message }, 400)
    }

    const items = await listDriveChildren(c.env.DB, user.id, parentId)
    const data: Array<Record<string, unknown>> = items.map((item) => ({ ...item, source: 'drive' }))

    if (parentId === null) {
        data.unshift({
            source: 'virtual',
            drive_item_id: 0,
            user_id: user.id,
            parent_id: null,
            kind: 'folder',
            display_name: 'Attachments',
            is_public: 0,
            deleted_at: null,
            created_at: new Date(0).toISOString(),
            updated_at: new Date(0).toISOString(),
            attachment_id: null,
            attachment_slug: null,
            filename: null,
            content_type: null,
            size: null,
            virtual_key: 'attachments',
        })
    }

    return c.json({ data, parent_id: parentId })
})

drive.post('/folders', async (c) => {
    const user = c.get('user')

    let body: { parent_id?: number | null; display_name?: string }
    try {
        body = await c.req.json()
    } catch {
        return c.json({ error: 'Invalid JSON body' }, 400)
    }

    const displayName = (body.display_name || '').trim()
    if (!displayName) return c.json({ error: 'display_name is required' }, 400)

    let parentId: number | null = null
    if (body.parent_id !== undefined && body.parent_id !== null) {
        if (!Number.isInteger(body.parent_id) || body.parent_id < 1) return c.json({ error: 'Invalid parent_id' }, 400)
        parentId = body.parent_id
    }

    try {
        const created = await createDriveFolder(c.env.DB, user.id, { parent_id: parentId, display_name: displayName })
        return c.json({ data: created }, 201)
    } catch (err) {
        return c.json({ error: (err as Error).message || 'Failed to create folder' }, 400)
    }
})

drive.post('/files', async (c) => {
    const user = c.get('user')
    if (!c.env.ATTACHMENTS) return c.json({ error: 'Attachments storage is not configured' }, 500)

    // Reject oversized uploads before buffering the multipart body into memory.
    // filePart.size (checked below) is only known *after* formData() has fully
    // parsed the request body, so this Content-Length check is the only thing
    // that can stop an oversized body from being read into the isolate at all.
    const declaredLength = Number.parseInt(c.req.header('content-length') ?? '', 10)
    if (Number.isFinite(declaredLength) && declaredLength > MAX_DRIVE_UPLOAD_BYTES) {
        return c.json({ error: 'File exceeds 100MB limit' }, 413)
    }

    let form: FormData
    try {
        form = await c.req.formData()
    } catch {
        return c.json({ error: 'Expected multipart/form-data' }, 400)
    }

    const filePart = form.get('file')
    if (!isUploadFileLike(filePart)) return c.json({ error: 'file is required' }, 400)

    const filename = sanitizeFilename(filePart.name)
    const contentType = filePart.type || 'application/octet-stream'
    const size = filePart.size
    if (!size || size < 1) return c.json({ error: 'File is empty' }, 400)
    if (size > MAX_DRIVE_UPLOAD_BYTES) return c.json({ error: 'File exceeds 100MB limit' }, 400)

    let parentId: number | null
    try {
        parentId = parseParentIdParam((form.get('parent_id') as string | null) ?? null)
    } catch (err) {
        return c.json({ error: (err as Error).message }, 400)
    }

    const fileLastModifiedRaw = form.get('fileLastModified')
    let fileLastModified: string | null = null
    if (typeof fileLastModifiedRaw === 'string' && fileLastModifiedRaw.trim()) {
        const parsedMs = parseInt(fileLastModifiedRaw, 10)
        if (Number.isInteger(parsedMs) && parsedMs > 0) {
            fileLastModified = new Date(parsedMs).toISOString()
        }
    }

    const objectKey = `drive/${user.id}/${Date.now()}-${crypto.randomUUID()}-${filename}`

    try {
        await c.env.ATTACHMENTS.put(objectKey, filePart.stream(), {
            httpMetadata: { contentType },
            customMetadata: {
                userId: String(user.id),
                filename,
            },
        })

        const attachment = await createAttachmentForUser(c.env.DB, {
            user_id: user.id,
            filename,
            content_type: contentType,
            size,
            url: objectKey,
            file_last_modified: fileLastModified,
            file_etag: null,
        })

        const driveItem = await createDriveFile(c.env.DB, user.id, {
            parent_id: parentId,
            display_name: filename,
            attachment_id: attachment.attachment_id,
        })

        return c.json({ data: { drive_item: driveItem, attachment } }, 201)
    } catch (err) {
        try {
            await c.env.ATTACHMENTS.delete(objectKey)
        } catch (cleanupErr) {
            console.error('drive upload cleanup failed — orphaned R2 object', {
                objectKey,
                userId: user.id,
                error: (cleanupErr as Error).message,
            })
        }
        return c.json({ error: (err as Error).message || 'Upload failed' }, 400)
    }
})

drive.patch('/items/:id', async (c) => {
    const user = c.get('user')
    const id = parseInt(c.req.param('id') ?? '', 10)
    if (!Number.isInteger(id) || id < 1) return c.json({ error: 'Invalid item id' }, 400)

    let body: { display_name?: string; parent_id?: number | null }
    try {
        body = await c.req.json()
    } catch {
        return c.json({ error: 'Invalid JSON body' }, 400)
    }

    try {
        const updated = await patchDriveItem(c.env.DB, user.id, id, {
            display_name: body.display_name,
            parent_id: body.parent_id,
        })
        if (!updated) return c.json({ error: 'Item not found' }, 404)
        return c.json({ data: updated })
    } catch (err) {
        return c.json({ error: (err as Error).message || 'Update failed' }, 400)
    }
})

drive.delete('/items/:id', async (c) => {
    const user = c.get('user')
    const id = parseInt(c.req.param('id') ?? '', 10)
    if (!Number.isInteger(id) || id < 1) return c.json({ error: 'Invalid item id' }, 400)

    const deleted = await softDeleteDriveItem(c.env.DB, user.id, id)
    if (!deleted) return c.json({ error: 'Item not found' }, 404)

    const R2_BATCH = 500
    if (c.env.ATTACHMENTS && deleted.r2_keys.length > 0) {
        for (let i = 0; i < deleted.r2_keys.length; i += R2_BATCH) {
            const batch = deleted.r2_keys.slice(i, i + R2_BATCH)
            try {
                await c.env.ATTACHMENTS.delete(batch)
            } catch (cleanupErr) {
                console.error('drive delete cleanup failed — orphaned R2 objects', {
                    keysCount: batch.length,
                    userId: user.id,
                    driveItemId: id,
                    error: (cleanupErr as Error).message,
                })
            }
        }
    }

    if (c.env.CDN_BUCKET && deleted.cdn_keys.length > 0) {
        for (let i = 0; i < deleted.cdn_keys.length; i += R2_BATCH) {
            const batch = deleted.cdn_keys.slice(i, i + R2_BATCH)
            try {
                await c.env.CDN_BUCKET.delete(batch)
                c.executionCtx.waitUntil(purgeCache(c.env, batch))
            } catch (cleanupErr) {
                console.error('drive delete CDN cleanup failed — orphaned CDN objects', {
                    keysCount: batch.length,
                    userId: user.id,
                    driveItemId: id,
                    error: (cleanupErr as Error).message,
                })
            }
        }
    }

    return c.json({
        data: {
            drive_item_id: id,
            deleted_items_count: deleted.deleted_items_count,
            deleted_r2_count: deleted.r2_keys.length,
        },
    })
})

drive.get('/search', async (c) => {
    const user = c.get('user')
    const q = (c.req.query('q') || '').trim()
    if (!q) return c.json({ data: [] })

    const scope = (c.req.query('scope') || 'drive').trim().toLowerCase()
    if (scope === 'attachments') {
        const items = await searchAttachmentShelf(c.env.DB, user.id, q)
        return c.json({
            data: items.map((item) => ({
                source: 'attachment',
                attachment_id: item.attachment_id,
                drive_item_id: item.linked_drive_item_id,
                kind: 'file',
                display_name: item.filename,
                content_type: item.content_type,
                size: item.size,
                created_at: item.created_at,
                attachment_slug: item.attachment_slug,
                tag_list: parseJsonArrayField(item.tag_list),
                summary: item.summary,
                ai_tags: parseJsonArrayField(item.ai_tags),
                ai_summary: item.ai_summary,
                note_ref_count: item.note_ref_count,
                is_attached_to_note: item.note_ref_count > 0 ? 1 : 0,
            })),
        })
    }

    const results = await searchDriveItems(c.env.DB, user.id, q)
    return c.json({ data: results })
})

drive.get('/picker', async (c) => {
    const user = c.get('user')
    const q = (c.req.query('q') || '').trim()
    const defaultLimit = q ? 24 : 5
    const rawLimit = parseInt(c.req.query('limit') || String(defaultLimit), 10)
    const limit = Math.min(Math.max(Number.isInteger(rawLimit) ? rawLimit : defaultLimit, 1), 50)

    const results = await listDriveAttachPickerItems(c.env.DB, user.id, q, limit)
    return c.json({
        data: results,
        meta: {
            q,
            mode: q ? 'search' : 'recent',
            limit,
        },
    })
})

drive.get('/items/:id/download', async (c) => {
    const user = c.get('user')
    const id = parseInt(c.req.param('id') ?? '', 10)
    if (!Number.isInteger(id) || id < 1) return c.json({ error: 'Invalid item id' }, 400)

    const item = await getDriveDownloadRecord(c.env.DB, user.id, id)
    if (!item) return c.json({ error: 'File not found' }, 404)

    const tokenSecret = getTokenSecret(c.env.TOKEN_SECRET)
    if (!tokenSecret) return c.json({ error: 'Attachment signing is not configured' }, 500)

    const signed = await createDriveDownloadToken(tokenSecret, user.id, id)
    const downloadUrl = new URL('/api/drive/download', c.req.url)
    downloadUrl.searchParams.set('t', signed.token)
    const inlineUrl = new URL(downloadUrl.toString())
    inlineUrl.searchParams.set('inline', '1')

    return c.json({
        data: {
            drive_item_id: id,
            filename: item.filename,
            url: downloadUrl.toString(),
            inline_url: inlineUrl.toString(),
            expires_at: new Date(signed.exp * 1000).toISOString(),
        },
    })
})

drive.get('/items/:id/info', async (c) => {
    const user = c.get('user')
    const id = parseInt(c.req.param('id') ?? '', 10)
    if (!Number.isInteger(id) || id < 1) return c.json({ error: 'Invalid item id' }, 400)

    const info = await getDriveAttachmentInfoByDriveItemId(c.env.DB, user.id, id)
    if (!info) return c.json({ error: 'File not found' }, 404)

    return c.json({ data: serializeDriveAttachmentInfo(info) })
})

drive.get('/attachments/:attachmentId/info', async (c) => {
    const user = c.get('user')
    const attachmentId = parseInt(c.req.param('attachmentId') ?? '', 10)
    if (!Number.isInteger(attachmentId) || attachmentId < 1) return c.json({ error: 'Invalid attachment id' }, 400)

    const info = await getDriveAttachmentInfoByAttachmentId(c.env.DB, user.id, attachmentId)
    if (!info) return c.json({ error: 'Attachment not found' }, 404)

    return c.json({ data: serializeDriveAttachmentInfo(info) })
})

drive.patch('/items/:id/inspector', async (c) => {
    const user = c.get('user')
    const id = parseInt(c.req.param('id') ?? '', 10)
    if (!Number.isInteger(id) || id < 1) return c.json({ error: 'Invalid item id' }, 400)

    let body: { filename?: unknown; summary?: unknown; tag_list?: unknown }
    try {
        body = await c.req.json()
    } catch {
        return c.json({ error: 'Invalid JSON body' }, 400)
    }

    if (body.filename !== undefined && typeof body.filename !== 'string') {
        return c.json({ error: 'filename must be a string' }, 400)
    }
    if (body.summary !== undefined && typeof body.summary !== 'string') {
        return c.json({ error: 'summary must be a string' }, 400)
    }
    if (body.tag_list !== undefined && !Array.isArray(body.tag_list)) {
        return c.json({ error: 'tag_list must be an array of strings' }, 400)
    }

    const info = await updateDriveAttachmentInspectorByDriveItemId(c.env.DB, user.id, id, {
        filename: body.filename as string | undefined,
        summary: body.summary as string | undefined,
        tag_list: body.tag_list as string[] | undefined,
    })

    if (!info) return c.json({ error: 'File not found' }, 404)
    return c.json({ data: serializeDriveAttachmentInfo(info) })
})

drive.patch('/attachments/:attachmentId/inspector', async (c) => {
    const user = c.get('user')
    const attachmentId = parseInt(c.req.param('attachmentId') ?? '', 10)
    if (!Number.isInteger(attachmentId) || attachmentId < 1) return c.json({ error: 'Invalid attachment id' }, 400)

    let body: { filename?: unknown; summary?: unknown; tag_list?: unknown }
    try {
        body = await c.req.json()
    } catch {
        return c.json({ error: 'Invalid JSON body' }, 400)
    }

    if (body.filename !== undefined && typeof body.filename !== 'string') {
        return c.json({ error: 'filename must be a string' }, 400)
    }
    if (body.summary !== undefined && typeof body.summary !== 'string') {
        return c.json({ error: 'summary must be a string' }, 400)
    }
    if (body.tag_list !== undefined && !Array.isArray(body.tag_list)) {
        return c.json({ error: 'tag_list must be an array of strings' }, 400)
    }

    const info = await updateDriveAttachmentInspectorByAttachmentId(c.env.DB, user.id, attachmentId, {
        filename: body.filename as string | undefined,
        summary: body.summary as string | undefined,
        tag_list: body.tag_list as string[] | undefined,
    })

    if (!info) return c.json({ error: 'Attachment not found' }, 404)
    return c.json({ data: serializeDriveAttachmentInfo(info) })
})

// Attach a file from Drive to a note without duplicating the R2 object.
drive.post('/items/:id/attach-to-note', async (c) => {
    const user = c.get('user')
    const id = parseInt(c.req.param('id') ?? '', 10)
    if (!Number.isInteger(id) || id < 1) return c.json({ error: 'Invalid item id' }, 400)

    const driveItem = await getDriveItemById(c.env.DB, user.id, id)
    if (!driveItem || driveItem.kind !== 'file') return c.json({ error: 'File not found' }, 404)

    let body: { note_id?: number; append?: boolean }
    try {
        body = await c.req.json()
    } catch {
        return c.json({ error: 'Invalid JSON body' }, 400)
    }

    const noteIdRaw = body.note_id
    if (typeof noteIdRaw !== 'number' || !Number.isInteger(noteIdRaw) || noteIdRaw < 1) {
        return c.json({ error: 'note_id is required' }, 400)
    }
    const noteId = noteIdRaw as number

    const link = await c.env.DB
        .prepare('SELECT attachment_id FROM drive_list WHERE drive_item_id = ? LIMIT 1')
        .bind(id)
        .first<{ attachment_id: number }>()

    if (!link) return c.json({ error: 'Attachment link not found' }, 404)

    const attachment = await c.env.DB
        .prepare('SELECT attachment_id, attachment_slug, filename, content_type FROM attachments WHERE attachment_id = ? LIMIT 1')
        .bind(link.attachment_id)
        .first<{ attachment_id: number; attachment_slug: string; filename: string; content_type: string }>()

    if (!attachment) return c.json({ error: 'Attachment not found' }, 404)

    const note = await c.env.DB
        .prepare('SELECT note_id FROM notes WHERE note_id = ? AND user_id = ? LIMIT 1')
        .bind(noteId, user.id)
        .first<{ note_id: number }>()

    if (!note) return c.json({ error: 'Note not found' }, 404)

    const maxRow = await c.env.DB
        .prepare('SELECT COALESCE(MAX(sort_order), -1) AS max_sort FROM attachment_list WHERE note_id = ?')
        .bind(noteId)
        .first<{ max_sort: number }>()

    const nextSort = (maxRow?.max_sort ?? -1) + 1

    await c.env.DB
        .prepare('INSERT OR IGNORE INTO attachment_list (note_id, sort_order, attachment_id) VALUES (?, ?, ?)')
        .bind(noteId, nextSort, link.attachment_id)
        .run()

    await c.env.DB
        .prepare(
            `UPDATE notes
             SET attachment_count = (SELECT COUNT(*) FROM attachment_list WHERE note_id = ?),
                 last_modified_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
             WHERE note_id = ? AND user_id = ?`,
        )
        .bind(noteId, noteId, user.id)
        .run()

    const permalinkUrl = buildNoteAttachmentPermalink(c.req.url, attachment.attachment_slug)
    const markdown = buildDriveAttachmentMarkdown(
        attachment.filename || driveItem.display_name,
        attachment.content_type || 'application/octet-stream',
        permalinkUrl,
    )
    const updatedNote = body.append === false
        ? null
        : await appendAttachmentMarkdownToNote(c.env.DB, {
            user_id: user.id,
            note_id: noteId,
            markdown,
        })

    return c.json({
        data: { note_id: noteId, attachment_id: link.attachment_id, markdown },
        ...(updatedNote ? { note: updatedNote } : {}),
    })
})

export default drive
