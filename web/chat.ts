import { api, apiError } from './lib/api.ts'
import { escHtml, qs } from './lib/dom.ts'
import { openLightbox, type LightboxItem } from './lib/lightbox.ts'
import { applyUserToHeader, initSuiteMenu, requireUser, type CurrentUser } from './lib/session.ts'

// ── Types ─────────────────────────────────────────────────────────────────────

type ChatChannel = {
    id: number
    name: string
    slug: string
}

type ChatAttachment = {
    id: number | string
    chat_id?: number | string
    filename: string
    content_type: string
    size: number
    url: string
    download_url: string
    created_at?: string
}

type PendingAttachment = {
    id: string
    file: File
    previewUrl: string | null
    isImage: boolean
}

type ChatMessage = {
    id: number | string
    channel_id?: number
    channel_slug?: string
    user_id?: number
    parent_id?: number | null
    content: string
    upvotes: number
    downvotes: number
    upvoters?: string[]
    downvoters?: string[]
    is_hidden: number
    created_at: string
    user_full_name: string | null
    user_slug_prefix: string
    user_is_admin?: number
    user_vote?: -1 | 0 | 1
    attachments?: ChatAttachment[]
    replies: ChatMessage[]
}

type SortMode = 'date' | 'popularity' | 'relevance'

// ── Constants ─────────────────────────────────────────────────────────────────

const EMOJI_LIST = [
    '😀', '😂', '😅', '😊', '😍', '😘', '😜', '🤔',
    '😴', '😭', '😡', '🥳', '😎', '🤗', '🙄', '😇',
    '👍', '👎', '👏', '🙌', '🙏', '💪', '👋', '✌️',
    '🤝', '👀', '🔥', '✨', '🎉', '💯', '⚡', '⭐',
    '❤️', '💔', '💕', '😢', '😱', '🤯', '😬', '🥰',
    '🤩', '😆', '😉', '🤣', '🙃', '😐', '👌', '🎂',
]

const AVATAR_COLORS = [
    '#4285F4', '#0F9D58', '#DB4437', '#F4B400',
    '#00897B', '#3949AB', '#E65100', '#6D4C41',
]

// ── State ─────────────────────────────────────────────────────────────────────

const state = {
    user: null as CurrentUser | null,
    channels: [] as ChatChannel[],
    currentChannel: 'general',
    sort: 'date' as SortMode,
    q: '',
    messages: [] as ChatMessage[],
    totalMessages: 0,
    minMessageId: null as number | null,
    hasMoreOlder: false,
    loadingOlder: false,
    stickToBottom: true,
    newMessageCount: 0,
    openReplyId: null as number | null,
    activeMsgId: null as number | null,
    replyDrafts: {} as Record<number, string>,
    pendingFiles: [] as PendingAttachment[],
    sending: false,
    aiProcessing: false,
    mobileSearchOpen: false,
    channelsCollapsed: localStorage.getItem('lumin_chat_channels_collapsed') === '1',
}

let pollTimer: ReturnType<typeof setTimeout> | null = null
let aiTimeout: ReturnType<typeof setTimeout> | null = null
let searchTimer: ReturnType<typeof setTimeout> | null = null

// ── Helpers ───────────────────────────────────────────────────────────────────

const el = <T extends HTMLElement>(sel: string) => qs(sel) as T

function avatarInitials(fullName: string | null | undefined, slugPrefix: string | undefined): string {
    const base = (fullName || slugPrefix || '?').trim()
    const parts = base.split(/\s+/).filter(Boolean)
    if (parts.length >= 2) return (parts[0]![0]! + parts[1]![0]!).toUpperCase()
    return base.slice(0, 2).toUpperCase()
}

function avatarColor(seed: string): string {
    let hash = 0
    for (let i = 0; i < seed.length; i++) {
        hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0
    }
    return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length]!
}

function linkifyUrls(raw: string): string {
    const escaped = escHtml(raw)
    return escaped.replace(
        /(https?:\/\/[^\s<>"']+)/g,
        (url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`,
    )
}

function formatTime(iso: string): string {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ''
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function formatDateKey(iso: string): string {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ''
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
}

function formatDividerTimestamp(iso: string): string {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ''
    const now = new Date()
    const timeStr = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

    const todayKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`
    const yesterday = new Date(now)
    yesterday.setDate(now.getDate() - 1)
    const yesterdayKey = `${yesterday.getFullYear()}-${yesterday.getMonth()}-${yesterday.getDate()}`
    const msgKey = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`

    if (msgKey === todayKey) return `Today ${timeStr}`
    if (msgKey === yesterdayKey) return `Yesterday ${timeStr}`
    if (d.getFullYear() === now.getFullYear()) {
        return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} · ${timeStr}`
    }
    return `${d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })} · ${timeStr}`
}

function formatShortDateTime(iso: string): string {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ''
    return d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

const MAX_ATTACHMENTS_PER_MESSAGE = 4
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
const IMAGE_RESIZE_MAX_PX = 1600
const IMAGE_COMPRESS_THRESHOLD_BYTES = 800_000

function isImageAttachment(ct?: string | null, name?: string | null): boolean {
    const base = (ct || '').split(';')[0]?.toLowerCase().trim() ?? ''
    if (base === 'image/jpeg' || base === 'image/png' || base === 'image/webp' || base === 'image/gif' || base === 'image/avif') {
        return true
    }
    return !base && /\.(jpe?g|png|webp|gif|avif)$/i.test(name || '')
}

function isPdfAttachment(ct?: string | null, name?: string | null): boolean {
    const base = (ct || '').split(';')[0]?.toLowerCase().trim() ?? ''
    return base === 'application/pdf' || /\.pdf$/i.test(name || '')
}

function isAllowedClientFile(file: File): boolean {
    const base = (file.type || '').split(';')[0]?.toLowerCase().trim() ?? ''
    if (base === 'image/svg+xml' || base === 'text/html') return false
    if (base.startsWith('image/') || base === 'application/pdf') return true
    return /\.(jpe?g|png|webp|gif|avif|heic|heif|pdf)$/i.test(file.name || '')
}

function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

async function prepareAttachmentFile(file: File): Promise<File> {
    const base = (file.type || '').split(';')[0]?.toLowerCase().trim() ?? ''
    if (base === 'application/pdf' || base === 'image/gif' || /\.pdf$|\.gif$/i.test(file.name || '')) {
        return file
    }
    if (!base.startsWith('image/') && !/\.(jpe?g|png|webp|avif|heic|heif)$/i.test(file.name || '')) {
        return file
    }

    try {
        const bitmap = await createImageBitmap(file)
        const { width, height } = bitmap
        const needsResize = width > IMAGE_RESIZE_MAX_PX || height > IMAGE_RESIZE_MAX_PX
        const needsConvert = base === 'image/heic' || base === 'image/heif' || !base
        const needsCompress = file.size > IMAGE_COMPRESS_THRESHOLD_BYTES

        if (!needsResize && !needsConvert && !needsCompress) {
            bitmap.close()
            return file
        }

        const scale = needsResize ? Math.min(IMAGE_RESIZE_MAX_PX / width, IMAGE_RESIZE_MAX_PX / height) : 1
        const targetW = Math.max(1, Math.round(width * scale))
        const targetH = Math.max(1, Math.round(height * scale))

        const canvas = document.createElement('canvas')
        canvas.width = targetW
        canvas.height = targetH
        const ctx = canvas.getContext('2d')
        if (!ctx) {
            bitmap.close()
            return file
        }
        ctx.drawImage(bitmap, 0, 0, targetW, targetH)
        bitmap.close()

        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82))
        if (!blob) return file
        // Keep original if JPEG conversion didn't shrink a non-HEIC file that wasn't resized
        if (!needsResize && !needsConvert && blob.size >= file.size) return file

        const stem = (file.name || 'photo').replace(/\.[^.]+$/, '')
        return new File([blob], `${stem}.jpg`, { type: 'image/jpeg', lastModified: file.lastModified })
    } catch {
        return file
    }
}

function renderPendingAttachments(): void {
    const strip = el<HTMLElement>('#pending-attachments')
    if (state.pendingFiles.length === 0) {
        strip.classList.add('hidden')
        strip.innerHTML = ''
        syncSendButton()
        return
    }

    strip.classList.remove('hidden')
    strip.innerHTML = state.pendingFiles.map((item) => {
        if (item.isImage && item.previewUrl) {
            return `
                <div class="relative w-16 h-16 rounded-[12px] overflow-hidden border border-g-border/80 bg-[#F5F5F7] flex-shrink-0">
                    <img src="${item.previewUrl}" alt="${escHtml(item.file.name)}" class="w-full h-full object-cover">
                    <button type="button" data-remove-pending="${item.id}" aria-label="Remove attachment"
                        class="absolute top-0.5 right-0.5 w-5 h-5 rounded-full bg-black/65 hover:bg-black/80 text-white text-xs leading-none inline-flex items-center justify-center">×</button>
                </div>`
        }
        return `
            <div class="relative inline-flex items-center gap-2 bg-[#F5F5F7] border border-g-border/80 rounded-[12px] pl-2.5 pr-7 py-1.5 max-w-[200px]">
                <span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-red-100 text-red-600 flex-shrink-0">PDF</span>
                <div class="min-w-0">
                    <p class="text-xs font-medium text-g-black truncate">${escHtml(item.file.name)}</p>
                    <p class="text-[10px] text-g-gray">${escHtml(formatBytes(item.file.size))}</p>
                </div>
                <button type="button" data-remove-pending="${item.id}" aria-label="Remove attachment"
                    class="absolute top-1 right-1 w-5 h-5 rounded-full bg-black/15 hover:bg-black/30 text-g-black text-xs leading-none inline-flex items-center justify-center">×</button>
            </div>`
    }).join('')
    syncSendButton()
}

function addPendingFiles(fileList: FileList | File[]): void {
    const incoming = Array.from(fileList)
    if (!incoming.length) return

    for (const file of incoming) {
        if (state.pendingFiles.length >= MAX_ATTACHMENTS_PER_MESSAGE) {
            alert(`You can attach up to ${MAX_ATTACHMENTS_PER_MESSAGE} files per message.`)
            break
        }
        if (!isAllowedClientFile(file)) {
            alert(`"${file.name || 'File'}" is not supported. Only images and PDFs are allowed.`)
            continue
        }
        if (file.size > MAX_ATTACHMENT_BYTES && !file.type.startsWith('image/')) {
            alert(`"${file.name}" exceeds the 10 MB limit.`)
            continue
        }
        const isImage = !isPdfAttachment(file.type, file.name)
        state.pendingFiles.push({
            id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            file,
            previewUrl: isImage ? URL.createObjectURL(file) : null,
            isImage,
        })
    }
    renderPendingAttachments()
}

function removePendingFile(id: string): void {
    const idx = state.pendingFiles.findIndex((p) => p.id === id)
    if (idx === -1) return
    const [removed] = state.pendingFiles.splice(idx, 1)
    if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl)
    renderPendingAttachments()
}

function clearPendingFiles(revokeUrls = true): void {
    if (revokeUrls) {
        for (const item of state.pendingFiles) {
            if (item.previewUrl) URL.revokeObjectURL(item.previewUrl)
        }
    }
    state.pendingFiles = []
    renderPendingAttachments()
}

function syncSendButton(): void {
    const input = el<HTMLTextAreaElement>('#message-input')
    const btn = el<HTMLButtonElement>('#btn-send')
    btn.disabled = state.sending || (input.value.trim().length === 0 && state.pendingFiles.length === 0)
}

function syncUrlState(): void {
    const params = new URLSearchParams()
    if (state.currentChannel && state.currentChannel !== 'general') params.set('channel', state.currentChannel)
    if (state.sort !== 'date') params.set('sort', state.sort)
    if (state.q) params.set('q', state.q)
    const qsStr = params.toString()
    const nextUrl = qsStr ? `${location.pathname}?${qsStr}` : location.pathname
    history.replaceState(null, '', nextUrl)
}

// ── Layout & Drawers ──────────────────────────────────────────────────────────

function applySidebarLayout(): void {
    const pane = el<HTMLElement>('#pane-channels')
    const btn = el<HTMLButtonElement>('#btn-toggle-channels')
    pane.classList.toggle('lg:hidden', state.channelsCollapsed)
    btn.classList.toggle('text-g-blue', !state.channelsCollapsed)
    btn.classList.toggle('bg-blue-50', !state.channelsCollapsed)
}

function openMobileChannelsDrawer(open: boolean): void {
    const pane = el<HTMLElement>('#pane-channels')
    const scrim = el<HTMLElement>('#channels-scrim')
    pane.classList.toggle('-translate-x-full', !open)
    pane.classList.toggle('translate-x-0', open)
    scrim.classList.toggle('hidden', !open)
}

// ── Rendering: Channels & Subheader ───────────────────────────────────────────

function renderChannels(): void {
    const nav = el<HTMLElement>('#channels-list')
    nav.innerHTML = state.channels.map((ch) => {
        const active = ch.slug === state.currentChannel
        const isAi = ch.slug === 'ai'
        return `
            <button type="button" data-channel="${escHtml(ch.slug)}"
                class="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-[10px] text-sm transition-colors text-left ${
                    active
                        ? 'bg-blue-50 text-g-blue font-semibold'
                        : 'text-g-black hover:bg-[#F3F4F6] font-medium'
                }">
                <span class="truncate"><span class="text-g-gray/70 mr-1">#</span>${escHtml(ch.slug)}</span>
                ${isAi ? '<span class="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-purple-50 text-purple-700 border border-purple-200/70">AI</span>' : ''}
            </button>`
    }).join('')
}

function renderChannelHeader(): void {
    const isAi = state.currentChannel === 'ai'
    el<HTMLElement>('#channel-title').textContent = `#${state.currentChannel}`
    el<HTMLElement>('#channel-ai-pill').classList.toggle('hidden', !isAi)
    el<HTMLTextAreaElement>('#message-input').placeholder = isAi
        ? 'Ask Lumin AI anything…'
        : `Message #${state.currentChannel}…`
}

function applySortPills(): void {
    const showSort = Boolean(state.q) || state.sort !== 'date'
    el<HTMLElement>('#sort-pills').classList.toggle('hidden', !showSort)
    el<HTMLButtonElement>('#sort-relevance-btn').classList.toggle('hidden', !state.q)
    document.querySelectorAll<HTMLButtonElement>('.sort-btn').forEach((btn) => {
        const active = btn.dataset.sort === state.sort
        btn.className = 'sort-btn text-[11px] font-medium px-2.5 py-1 rounded-full border transition-colors ' + (
            active
                ? 'border-[#007AFF] text-[#007AFF] bg-blue-50/70'
                : 'border-g-border text-g-gray bg-white hover:border-[#007AFF]'
        )
    })
}

function updateNewMessagesBadge(): void {
    const badge = el<HTMLButtonElement>('#btn-new-messages')
    if (state.newMessageCount > 0) {
        badge.textContent = `${state.newMessageCount} new message${state.newMessageCount === 1 ? '' : 's'} ↓`
        badge.classList.remove('hidden')
    } else {
        badge.classList.add('hidden')
    }
}

// ── Rendering: Messages ───────────────────────────────────────────────────────

function renderTapbacks(msg: ChatMessage, isOwn: boolean): string {
    const parts: string[] = []
    if (msg.upvotes > 0) {
        parts.push(
            `<button type="button" class="vote-count inline-flex items-center gap-0.5 text-[11px] leading-none font-medium px-1.5 py-0.5 rounded-full bg-white border border-g-border/90 text-g-black shadow-xs ring-2 ring-white hover:border-[#007AFF] transition-colors"
                data-vote-type="up" data-voters="${escHtml(JSON.stringify(msg.upvoters || []))}">👍${msg.upvotes > 1 ? `<span>${msg.upvotes}</span>` : ''}</button>`,
        )
    }
    if (msg.downvotes > 0) {
        parts.push(
            `<button type="button" class="vote-count inline-flex items-center gap-0.5 text-[11px] leading-none font-medium px-1.5 py-0.5 rounded-full bg-white border border-g-border/90 text-g-black shadow-xs ring-2 ring-white hover:border-[#007AFF] transition-colors"
                data-vote-type="down" data-voters="${escHtml(JSON.stringify(msg.downvoters || []))}">👎${msg.downvotes > 1 ? `<span>${msg.downvotes}</span>` : ''}</button>`,
        )
    }
    if (!parts.length) return ''
    return `<div class="absolute -top-2.5 ${isOwn ? '-left-1.5' : '-right-1.5'} z-10 flex items-center gap-0.5">${parts.join('')}</div>`
}

function renderMessageAttachments(msg: ChatMessage, isOwn: boolean): string {
    const atts = msg.attachments || []
    if (!atts.length) return ''

    const images = atts.filter((a) => isImageAttachment(a.content_type, a.filename))
    const files = atts.filter((a) => !isImageAttachment(a.content_type, a.filename))
    const parts: string[] = []

    if (images.length > 0) {
        const gridCls = images.length > 1 ? 'grid grid-cols-2 gap-1' : 'flex'
        parts.push(`
            <div class="${gridCls}">
                ${images.map((att) => `
                    <button type="button" data-open-att-msg="${msg.id}" data-open-att-id="${att.id}"
                        style="-webkit-touch-callout:none"
                        class="block select-none overflow-hidden rounded-[14px] bg-black/5 focus:outline-none focus:ring-2 focus:ring-[#007AFF] ${images.length > 1 ? 'aspect-square' : ''}">
                        <img src="${escHtml(att.url)}" alt="${escHtml(att.filename)}" draggable="false" style="-webkit-touch-callout:none"
                            class="${images.length > 1 ? 'w-full h-full object-cover' : 'max-h-72 max-w-full object-cover'} block select-none cursor-zoom-in">
                    </button>`).join('')}
            </div>`)
    }

    if (files.length > 0) {
        parts.push(`
            <div class="space-y-1 ${images.length > 0 ? 'mt-1.5' : ''}">
                ${files.map((att) => `
                    <button type="button" data-open-att-msg="${msg.id}" data-open-att-id="${att.id}"
                        class="w-full flex items-center gap-2.5 text-left rounded-[12px] px-3 py-2 transition-colors ${
                            isOwn
                                ? 'bg-white/15 hover:bg-white/25 text-white'
                                : 'bg-white/80 hover:bg-white text-g-black border border-g-border/70'
                        }">
                        <span class="text-[10px] font-bold px-1.5 py-0.5 rounded flex-shrink-0 ${
                            isOwn ? 'bg-white/25 text-white' : 'bg-red-100 text-red-600'
                        }">PDF</span>
                        <div class="min-w-0 flex-1">
                            <div class="text-xs font-medium truncate">${escHtml(att.filename)}</div>
                            <div class="text-[10px] ${isOwn ? 'text-white/80' : 'text-g-gray'}">${escHtml(formatBytes(att.size))}</div>
                        </div>
                    </button>`).join('')}
            </div>`)
    }

    return parts.join('')
}

function findMessageById(id: number | string): ChatMessage | null {
    for (const m of state.messages) {
        if (String(m.id) === String(id)) return m
        for (const r of m.replies || []) {
            if (String(r.id) === String(id)) return r
        }
    }
    return null
}

function openMessageAttachmentInLightbox(msgId: string, attId: string): void {
    const msg = findMessageById(msgId)
    const atts = msg?.attachments || []
    if (!atts.length) return
    const items: LightboxItem[] = atts.map((att) => ({
        title: att.filename,
        filename: att.filename,
        contentType: att.content_type,
        size: att.size,
        inlineUrl: att.url,
        downloadUrl: att.download_url,
    }))
    const startIdx = Math.max(0, atts.findIndex((a) => String(a.id) === String(attId)))
    openLightbox(items, startIdx)
}

function renderActionButtons(msg: ChatMessage, isAdmin: boolean, includeReply: boolean): string {
    return `
        <button type="button" data-vote="1" data-id="${msg.id}" title="Upvote"
            class="w-6 h-6 rounded-full inline-flex items-center justify-center transition-colors ${msg.user_vote === 1 ? 'bg-blue-100 text-[#007AFF]' : 'text-g-gray hover:bg-gray-100'}">👍</button>
        <button type="button" data-vote="-1" data-id="${msg.id}" title="Downvote"
            class="w-6 h-6 rounded-full inline-flex items-center justify-center transition-colors ${msg.user_vote === -1 ? 'bg-blue-100 text-[#007AFF]' : 'text-g-gray hover:bg-gray-100'}">👎</button>
        ${includeReply ? `<button type="button" data-reply-open="${msg.id}" title="Reply"
            class="px-2 py-0.5 rounded-full text-g-gray hover:text-[#007AFF] hover:bg-blue-50 transition-colors">Reply</button>` : ''}
        ${isAdmin ? `<button type="button" data-mod-id="${msg.id}" data-hidden="${msg.is_hidden}"
            class="px-1.5 py-0.5 rounded-full text-red-500 hover:bg-red-50 transition-colors">${msg.is_hidden === 1 ? 'Unhide' : 'Hide'}</button>` : ''}`
}

function renderMobileActionsToggle(id: number | string, isActive: boolean): string {
    return `<button type="button" data-toggle-actions="${id}" aria-label="Message actions" aria-expanded="${isActive ? 'true' : 'false'}"
        class="md:hidden flex-shrink-0 w-7 h-7 rounded-full inline-flex items-center justify-center transition-colors ${
            isActive
                ? 'bg-blue-50 text-[#007AFF]'
                : 'text-g-gray/55 hover:text-[#007AFF] hover:bg-gray-100 active:bg-gray-200'
        }">
        <svg class="w-4 h-4" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="5" cy="12" r="1.75" />
            <circle cx="12" cy="12" r="1.75" />
            <circle cx="19" cy="12" r="1.75" />
        </svg>
    </button>`
}

function renderReply(reply: ChatMessage): string {
    const isAi = reply.user_slug_prefix === 'lumin-ai'
    const initials = isAi ? 'AI' : avatarInitials(reply.user_full_name, reply.user_slug_prefix)
    const color = isAi ? '#7E22CE' : avatarColor(reply.user_slug_prefix || 'u')
    const isAdmin = state.user?.is_admin === 1
    const isPersisted = typeof reply.id === 'number'
    const hasTapbacks = reply.upvotes > 0 || reply.downvotes > 0
    const isActive = isPersisted && state.activeMsgId === reply.id
    const actionBtns = isPersisted ? renderActionButtons(reply, isAdmin, false) : ''
    const hasAttachments = (reply.attachments?.length ?? 0) > 0

    return `
        <div class="group/reply ${hasTapbacks ? 'mt-3.5' : 'mt-1.5'} pl-2.5 border-l-2 ${isAi ? 'border-purple-200' : 'border-g-border/70'}">
            <div class="flex items-center gap-1 max-w-full">
                <div class="relative inline-block min-w-0 max-w-full">
                    <div ${isPersisted ? `data-bubble-id="${reply.id}"` : ''} title="${escHtml(formatShortDateTime(reply.created_at))}"
                        class="relative min-w-0 max-w-full ${isAi ? 'chat-bubble-ai' : 'bg-[#F2F2F7] text-g-black'} chat-bubble-tail px-3.5 py-2 cursor-pointer md:cursor-auto">
                        ${renderTapbacks(reply, false)}
                        <div class="flex items-center gap-1.5 mb-0.5">
                            <span class="w-4 h-4 rounded-full text-white text-[9px] font-semibold inline-flex items-center justify-center flex-shrink-0"
                                style="background-color:${color}">${escHtml(initials)}</span>
                            <span class="text-[11px] font-semibold text-g-black/85">${escHtml(reply.user_full_name || reply.user_slug_prefix)}</span>
                            ${isAi ? '<span class="text-[9px] font-semibold px-1.5 py-0.2 rounded-full bg-purple-100/90 text-purple-700">AI</span>' : ''}
                        </div>
                        ${hasAttachments ? `<div class="${reply.content ? 'mb-1.5' : ''}">${renderMessageAttachments(reply, false)}</div>` : ''}
                        ${reply.content ? `<div class="text-[15px] sm:text-sm whitespace-pre-wrap break-words leading-snug">${linkifyUrls(reply.content)}</div>` : ''}
                    </div>
                    ${isPersisted ? `
                        <div class="hidden md:flex items-center gap-0.5 text-[11px] bg-white/95 border border-g-border/80 rounded-full px-1 py-0.5 shadow-xs absolute top-1/2 -translate-y-1/2 left-full ml-1.5 z-10 opacity-0 group-hover/reply:opacity-100 focus-within:opacity-100 transition-opacity whitespace-nowrap">${actionBtns}</div>` : ''}
                </div>
                ${isPersisted && hasAttachments ? renderMobileActionsToggle(reply.id, isActive) : ''}
            </div>
            ${isActive ? `
                <div class="flex md:hidden items-center gap-1.5 mt-1">
                    <div class="inline-flex items-center gap-0.5 text-[11px] bg-white border border-g-border/80 rounded-full px-1 py-0.5 shadow-xs">${actionBtns}</div>
                    <span class="text-[10px] text-g-gray/70">${escHtml(formatShortDateTime(reply.created_at))}</span>
                </div>` : ''}
        </div>`
}

const DIVIDER_GAP_MS = 20 * 60_000
const BURST_GAP_MS = 5 * 60_000

function sameSenderBurst(prev: ChatMessage, curr: ChatMessage): boolean {
    if ((prev.replies?.length ?? 0) > 0) return false
    const prevKey = prev.user_slug_prefix || String(prev.user_id || '')
    const currKey = curr.user_slug_prefix || String(curr.user_id || '')
    if (prevKey !== currKey) return false
    if (formatDateKey(prev.created_at) !== formatDateKey(curr.created_at)) return false
    const prevMs = new Date(prev.created_at).getTime() || 0
    const currMs = new Date(curr.created_at).getTime() || 0
    return Math.abs(currMs - prevMs) < BURST_GAP_MS
}

function needsTimestampDivider(prev: ChatMessage | undefined, curr: ChatMessage): boolean {
    if (!prev) return true
    if (formatDateKey(prev.created_at) !== formatDateKey(curr.created_at)) return true
    const prevMs = new Date(prev.created_at).getTime() || 0
    const currMs = new Date(curr.created_at).getTime() || 0
    return Math.abs(currMs - prevMs) >= DIVIDER_GAP_MS
}

function renderMessages(): void {
    const listEl = el<HTMLElement>('#messages-list')
    el<HTMLElement>('#load-older-wrap').classList.toggle('hidden', !state.hasMoreOlder)

    if (state.messages.length === 0 && !state.aiProcessing) {
        listEl.innerHTML = `
            <div class="text-center py-16 text-g-gray">
                <p class="text-sm font-semibold text-g-black">No messages yet in #${escHtml(state.currentChannel)}</p>
                <p class="text-xs mt-1">${state.q ? 'Try a different search term.' : 'Send the first message below.'}</p>
            </div>`
        return
    }

    const isAdmin = state.user?.is_admin === 1
    const chunks: string[] = []

    for (let i = 0; i < state.messages.length; i++) {
        const msg = state.messages[i]!
        const prev = i > 0 ? state.messages[i - 1] : undefined
        const next = i + 1 < state.messages.length ? state.messages[i + 1] : undefined

        const showDivider = needsTimestampDivider(prev, msg)
        if (showDivider) {
            const label = formatDividerTimestamp(msg.created_at)
            if (label) {
                chunks.push(`
                    <div class="text-center my-4 first:mt-1 select-none">
                        <span class="text-[11px] font-medium text-g-gray/65">${escHtml(label)}</span>
                    </div>`)
            }
        }

        const isAi = msg.user_slug_prefix === 'lumin-ai'
        const isOwn = !isAi && msg.user_slug_prefix === state.user?.slug_prefix
        const isFirstInBurst = showDivider || !prev || !sameSenderBurst(prev, msg)
        const nextHasDivider = next ? needsTimestampDivider(msg, next) : true
        const isLastInBurst = !next || nextHasDivider || !sameSenderBurst(msg, next)

        const initials = isAi ? 'AI' : avatarInitials(msg.user_full_name, msg.user_slug_prefix)
        const color = isAi ? '#7E22CE' : avatarColor(msg.user_slug_prefix || 'u')
        const bubbleBase = isOwn ? 'chat-bubble-mine' : isAi ? 'chat-bubble-ai' : 'chat-bubble-theirs'
        const bubbleCls = `${bubbleBase}${isLastInBurst ? ' chat-bubble-tail' : ''}`
        const isPersisted = typeof msg.id === 'number'
        const replyOpen = isPersisted && state.openReplyId === msg.id
        const isActive = isPersisted && state.activeMsgId === msg.id
        const hasTapbacks = msg.upvotes > 0 || msg.downvotes > 0

        const rowSpacing = hasTapbacks
            ? 'mt-3.5'
            : isFirstInBurst
                ? (showDivider ? 'mt-1' : 'mt-3')
                : 'mt-0.5'

        const avatarSlot = isOwn
            ? ''
            : isLastInBurst
                ? `<div class="w-7 h-7 rounded-full text-white text-[11px] font-semibold flex items-center justify-center flex-shrink-0 self-end mb-0.5" style="background-color:${color}">${escHtml(initials)}</div>`
                : '<div class="w-7 flex-shrink-0"></div>'

        const senderLabel = !isOwn && isFirstInBurst
            ? `<div class="text-[11px] font-medium text-g-gray/75 ml-10 mb-0.5">${escHtml(msg.user_full_name || msg.user_slug_prefix)}</div>`
            : ''

        const actionBtns = isPersisted ? renderActionButtons(msg, isAdmin, true) : ''
        const hasAttachments = (msg.attachments?.length ?? 0) > 0
        const hasText = msg.content.trim().length > 0
        const imageOnlyBubble = hasAttachments && !hasText && (msg.attachments || []).every((a) => isImageAttachment(a.content_type, a.filename))
        const bubbleFrameCls = imageOnlyBubble
            ? 'rounded-[16px] p-0.5 bg-transparent'
            : `${bubbleCls} ${hasAttachments ? 'p-1.5' : 'px-3.5 py-1.5'}`

        chunks.push(`
            <article class="group/msg ${rowSpacing}">
                ${senderLabel}
                <div class="flex ${isOwn ? 'justify-end' : 'justify-start'} gap-2 items-end">
                    ${avatarSlot}
                    <div class="max-w-[88%] sm:max-w-[76%] min-w-0 flex flex-col ${isOwn ? 'items-end' : 'items-start'}">
                        <div class="${isPersisted && hasAttachments ? `flex items-center gap-1 max-w-full ${isOwn ? 'flex-row-reverse' : 'flex-row'}` : 'max-w-full'}">
                            <div class="relative min-w-0 max-w-full">
                                <div ${isPersisted ? `data-bubble-id="${msg.id}"` : ''} title="${escHtml(formatShortDateTime(msg.created_at))}"
                                    class="relative ${bubbleFrameCls} text-[15px] sm:text-sm leading-snug cursor-pointer md:cursor-auto">
                                    ${renderTapbacks(msg, isOwn)}
                                    ${hasAttachments ? renderMessageAttachments(msg, isOwn) : ''}
                                    ${hasText ? `<div class="whitespace-pre-wrap break-words ${hasAttachments ? 'px-2 pt-1.5 pb-0.5' : ''}">${linkifyUrls(msg.content)}</div>` : ''}
                                </div>
                                ${isPersisted ? `
                                    <div class="hidden md:flex items-center gap-0.5 text-[11px] bg-white/95 border border-g-border/80 rounded-full px-1 py-0.5 shadow-xs absolute top-1/2 -translate-y-1/2 ${isOwn ? 'right-full mr-1.5' : 'left-full ml-1.5'} z-10 opacity-0 group-hover/msg:opacity-100 focus-within:opacity-100 transition-opacity whitespace-nowrap">${actionBtns}</div>` : ''}
                            </div>
                            ${isPersisted && hasAttachments ? renderMobileActionsToggle(msg.id, isActive) : ''}
                        </div>
                        ${isActive ? `
                            <div class="flex md:hidden items-center gap-1.5 mt-1 ${isOwn ? 'flex-row-reverse' : 'flex-row'}">
                                <div class="inline-flex items-center gap-0.5 text-[11px] bg-white border border-g-border/80 rounded-full px-1 py-0.5 shadow-xs">${actionBtns}</div>
                                <span class="text-[10px] text-g-gray/70">${escHtml(formatTime(msg.created_at))}</span>
                            </div>` : ''}
                    </div>
                </div>

                ${isPersisted ? `
                    <div class="${isOwn ? 'flex justify-end' : 'sm:pl-9'}">
                        <form data-reply-form="${msg.id}" class="${replyOpen ? '' : 'hidden'} w-full sm:max-w-[76%] mt-1.5 bg-[#F5F5F7] border border-g-border/80 rounded-[16px] p-2.5">
                            <textarea data-reply-input="${msg.id}" rows="2" maxlength="4000" placeholder="Write a reply…"
                                class="w-full text-sm text-g-black bg-transparent border-0 resize-none focus:outline-none">${escHtml(state.replyDrafts[msg.id as number] ?? '')}</textarea>
                            <div class="mt-1.5 flex justify-end gap-1.5">
                                <button type="button" data-reply-cancel="${msg.id}"
                                    class="text-xs font-medium text-g-gray px-3 py-1 rounded-full border border-g-border bg-white hover:bg-gray-50">Cancel</button>
                                <button type="submit"
                                    class="text-xs font-medium bg-[#007AFF] hover:bg-[#0066D6] text-white px-3.5 py-1 rounded-full">Reply</button>
                            </div>
                        </form>
                    </div>` : ''}

                ${(msg.replies?.length ?? 0) > 0 ? `<div class="w-full sm:max-w-[82%] ${isOwn ? 'sm:ml-auto' : 'sm:pl-9'}">${msg.replies.map(renderReply).join('')}</div>` : ''}
            </article>`)
    }

    if (state.aiProcessing && state.currentChannel === 'ai') {
        chunks.push(`
            <article class="flex justify-start items-end gap-2 mt-3 opacity-90">
                <div class="w-7 h-7 rounded-full text-white text-[11px] font-semibold flex items-center justify-center flex-shrink-0 mb-0.5" style="background-color:#7E22CE">AI</div>
                <div>
                    <div class="text-[11px] font-medium text-g-gray/75 ml-1 mb-0.5">Lumin AI</div>
                    <div class="chat-bubble-ai chat-bubble-tail px-4 py-3 flex items-center gap-1.5">
                        <span class="w-2 h-2 rounded-full bg-purple-400 animate-bounce" style="animation-delay:0ms"></span>
                        <span class="w-2 h-2 rounded-full bg-purple-400 animate-bounce" style="animation-delay:150ms"></span>
                        <span class="w-2 h-2 rounded-full bg-purple-400 animate-bounce" style="animation-delay:300ms"></span>
                    </div>
                </div>
            </article>`)
    }

    listEl.innerHTML = chunks.join('')
}

function messagesSignature(msgs: ChatMessage[]): string {
    return msgs.map((m) => {
        const attSig = (m.attachments || []).map((a) => a.id).join(',')
        const repSig = (m.replies || []).map((r) =>
            `${r.id}:${r.upvotes}:${r.downvotes}:${r.user_vote ?? 0}:${r.is_hidden}:${(r.attachments || []).map((a) => a.id).join(',')}`,
        ).join(';')
        return `${m.id}:${m.upvotes}:${m.downvotes}:${m.user_vote ?? 0}:${m.is_hidden}:${attSig}[${repSig}]`
    }).join('|')
}

function scrollToBottom(force = false): void {
    if (force) state.stickToBottom = true
    if (!force && !state.stickToBottom) return
    const scroller = el<HTMLElement>('#messages-scroll')
    requestAnimationFrame(() => {
        scroller.scrollTop = scroller.scrollHeight
    })
}

// ── Voter Popover ─────────────────────────────────────────────────────────────

function showVoterPopover(anchor: HTMLElement, voters: string[], type: string): void {
    const pop = el<HTMLElement>('#voter-popover')
    if (!voters.length) {
        pop.classList.add('hidden')
        return
    }
    const label = type === 'up' ? 'Upvoted by' : 'Downvoted by'
    pop.innerHTML = `<p class="font-semibold mb-0.5">${label}</p><p class="text-white/85">${escHtml(voters.join(', '))}</p>`
    pop.classList.remove('hidden')

    const rect = anchor.getBoundingClientRect()
    const popRect = pop.getBoundingClientRect()
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - popRect.width - 8))
    const top = Math.max(8, rect.top - popRect.height - 8)
    pop.style.left = `${left}px`
    pop.style.top = `${top}px`
}

function hideVoterPopover(): void {
    el<HTMLElement>('#voter-popover').classList.add('hidden')
}

// ── Data Fetching & Polling ───────────────────────────────────────────────────

async function loadChannels(): Promise<void> {
    const res = await api('GET', '/api/chat/channels')
    if (!res.ok) throw new Error(await apiError(res))
    const { data } = (await res.json()) as { data: ChatChannel[] }
    state.channels = data || []
    if (state.channels.length > 0 && !state.channels.some((c) => c.slug === state.currentChannel)) {
        state.currentChannel = state.channels[0]!.slug
    }
    renderChannels()
    renderChannelHeader()
}

async function loadMessages(opts: { silent?: boolean; forceScrollBottom?: boolean; loadOlder?: boolean } = {}): Promise<void> {
    const { silent = false, forceScrollBottom = false, loadOlder = false } = opts
    if (loadOlder && state.loadingOlder) return
    if (loadOlder) state.loadingOlder = true

    // Preserve active reply input focus across silent polls
    const activeEl = document.activeElement
    const activeReplyInput = activeEl instanceof HTMLTextAreaElement && activeEl.dataset.replyInput ? activeEl : null
    const focusReplyId = activeReplyInput ? Number(activeReplyInput.dataset.replyInput) : null
    const focusStart = activeReplyInput?.selectionStart ?? null
    const focusEnd = activeReplyInput?.selectionEnd ?? null

    if (!silent) {
        el<HTMLElement>('#status-text').textContent = 'Loading…'
    }

    const params = new URLSearchParams({
        channel: state.currentChannel,
        sort: state.sort,
    })
    if (state.q) params.set('q', state.q)
    if (loadOlder && state.minMessageId) {
        params.set('before_id', String(state.minMessageId))
    }

    try {
        const res = await api('GET', `/api/chat/messages?${params.toString()}`)
        if (!res.ok) return
        const payload = (await res.json()) as { data: ChatMessage[]; meta: { total: number; limit: number } }
        const fetched = payload.data || []
        state.totalMessages = payload.meta?.total ?? fetched.length

        const scroller = el<HTMLElement>('#messages-scroll')

        if (loadOlder) {
            if (fetched.length === 0) {
                state.hasMoreOlder = false
                el<HTMLElement>('#load-older-wrap').classList.add('hidden')
                return
            }
            const prevHeight = scroller.scrollHeight
            const existingIds = new Set(state.messages.map((m) => m.id))
            const uniqueOlder = fetched.filter((m) => !existingIds.has(m.id))
            state.messages = [...uniqueOlder, ...state.messages]
            state.hasMoreOlder = state.messages.length < state.totalMessages
            updateMessageBounds()
            renderMessages()
            requestAnimationFrame(() => {
                scroller.scrollTop = scroller.scrollHeight - prevHeight
            })
            return
        }

        // If user is scrolled up during a background poll, show badge instead of jumping
        if (silent && !state.stickToBottom && !forceScrollBottom && state.messages.length > 0) {
            const existingIds = new Set<number | string>()
            for (const m of state.messages) {
                existingIds.add(m.id)
                for (const r of m.replies || []) existingIds.add(r.id)
            }
            let incomingCount = 0
            for (const m of fetched) {
                if (!existingIds.has(m.id)) incomingCount++
                for (const r of m.replies || []) {
                    if (!existingIds.has(r.id)) incomingCount++
                }
            }
            if (incomingCount > 0) {
                state.newMessageCount = incomingCount
                updateNewMessagesBadge()
            }
            el<HTMLElement>('#status-text').textContent = `${state.totalMessages} message${state.totalMessages === 1 ? '' : 's'}`
            return
        }

        // Avoid tearing down DOM & resetting image heights/scroll on silent polls when nothing changed
        const prevSig = messagesSignature(state.messages)
        const nextSig = messagesSignature(fetched)

        state.messages = fetched
        state.newMessageCount = 0
        updateNewMessagesBadge()
        state.hasMoreOlder = state.sort === 'date' && !state.q && state.messages.length < state.totalMessages
        updateMessageBounds()

        if (state.openReplyId !== null && !state.messages.some((m) => m.id === state.openReplyId)) {
            state.openReplyId = null
        }

        // Clear AI processing indicator once reply lands
        let aiCleared = false
        if (state.aiProcessing && state.currentChannel === 'ai' && state.messages.length > 0) {
            const last = state.messages[state.messages.length - 1]
            if (last?.replies?.length) {
                state.aiProcessing = false
                aiCleared = true
                if (aiTimeout) { clearTimeout(aiTimeout); aiTimeout = null }
            }
        }

        el<HTMLElement>('#status-text').textContent = `${state.totalMessages} message${state.totalMessages === 1 ? '' : 's'}`

        if (silent && !forceScrollBottom && !aiCleared && prevSig === nextSig) {
            return
        }

        renderMessages()

        if (focusReplyId !== null) {
            const restored = document.querySelector<HTMLTextAreaElement>(`[data-reply-input="${focusReplyId}"]`)
            if (restored) {
                restored.focus()
                if (focusStart !== null && focusEnd !== null) {
                    restored.setSelectionRange(focusStart, focusEnd)
                }
            }
        }

        scrollToBottom(forceScrollBottom)
    } finally {
        state.loadingOlder = false
    }
}

function updateMessageBounds(): void {
    const numericIds = state.messages.map((m) => m.id).filter((id): id is number => typeof id === 'number')
    state.minMessageId = numericIds.length > 0 ? Math.min(...numericIds) : null
}

function scheduleNextPoll(): void {
    if (pollTimer) clearTimeout(pollTimer)
    const delay = state.aiProcessing ? 2000 : 10_000
    pollTimer = setTimeout(async () => {
        if (!document.hidden) {
            await loadMessages({ silent: true }).catch(() => null)
        }
        scheduleNextPoll()
    }, delay)
}

// ── Actions ───────────────────────────────────────────────────────────────────

async function postMessage(content: string, pending: PendingAttachment[] = []): Promise<void> {
    if (state.sending) return
    state.sending = true
    syncSendButton()

    const tempId = `temp-${Date.now()}`
    const optimisticAttachments: ChatAttachment[] = pending.map((p, idx) => ({
        id: `${tempId}-att-${idx}`,
        filename: p.file.name,
        content_type: p.file.type || (p.isImage ? 'image/jpeg' : 'application/pdf'),
        size: p.file.size,
        url: p.previewUrl || '',
        download_url: p.previewUrl || '',
    }))

    const optimistic: ChatMessage = {
        id: tempId,
        content,
        upvotes: 0,
        downvotes: 0,
        is_hidden: 0,
        created_at: new Date().toISOString(),
        user_full_name: state.user?.full_name ?? null,
        user_slug_prefix: state.user?.slug_prefix || 'you',
        attachments: optimisticAttachments,
        replies: [],
    }

    state.messages = [...state.messages, optimistic]
    if (state.currentChannel === 'ai' && content.length > 0) {
        state.aiProcessing = true
        if (aiTimeout) clearTimeout(aiTimeout)
        aiTimeout = setTimeout(() => {
            state.aiProcessing = false
            renderMessages()
        }, 60_000)
        scheduleNextPoll()
    }

    renderMessages()
    scrollToBottom(true)

    try {
        let res: Response
        if (pending.length > 0) {
            const preparedFiles = await Promise.all(pending.map((p) => prepareAttachmentFile(p.file)))
            const form = new FormData()
            form.append('channel_slug', state.currentChannel)
            form.append('content', content)
            for (const file of preparedFiles) {
                form.append('files', file)
            }
            res = await fetch('/api/chat/messages', { method: 'POST', body: form })
        } else {
            res = await api('POST', '/api/chat/messages', {
                channel_slug: state.currentChannel,
                content,
            })
        }

        if (!res.ok) {
            state.messages = state.messages.filter((m) => m.id !== tempId)
            state.aiProcessing = false
            if (aiTimeout) { clearTimeout(aiTimeout); aiTimeout = null }
            renderMessages()
            alert(await apiError(res))
            return
        }

        await loadMessages({ silent: true, forceScrollBottom: true })
    } finally {
        for (const p of pending) {
            if (p.previewUrl) URL.revokeObjectURL(p.previewUrl)
        }
        state.sending = false
        syncSendButton()
    }
}

// ── Event Wiring ──────────────────────────────────────────────────────────────

function bindEvents(): void {
    // Sidebar toggles
    el('#btn-toggle-channels').addEventListener('click', () => {
        state.channelsCollapsed = !state.channelsCollapsed
        localStorage.setItem('lumin_chat_channels_collapsed', state.channelsCollapsed ? '1' : '0')
        applySidebarLayout()
    })
    el('#btn-mobile-channels').addEventListener('click', () => openMobileChannelsDrawer(true))
    el('#btn-close-channels').addEventListener('click', () => openMobileChannelsDrawer(false))
    el('#channels-scrim').addEventListener('click', () => openMobileChannelsDrawer(false))

    // Channel switching
    el('#channels-list').addEventListener('click', async (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-channel]')
        if (!btn) return
        const nextSlug = btn.dataset.channel!
        openMobileChannelsDrawer(false)
        if (nextSlug === state.currentChannel) return
        state.currentChannel = nextSlug
        state.openReplyId = null
        state.activeMsgId = null
        state.aiProcessing = false
        state.stickToBottom = true
        state.newMessageCount = 0
        renderChannels()
        renderChannelHeader()
        syncUrlState()
        await loadMessages({ forceScrollBottom: true })
    })

    // Search + mobile search toggle
    const searchWrap = el<HTMLElement>('#chat-search-wrap')
    const mobileSpacer = el<HTMLElement>('#mobile-header-spacer')
    const btnMobileSearch = el<HTMLButtonElement>('#btn-mobile-search')
    const searchInput = el<HTMLInputElement>('#chat-search')

    const applyMobileSearch = (open: boolean) => {
        state.mobileSearchOpen = open
        searchWrap.classList.toggle('hidden', !open)
        mobileSpacer.classList.toggle('hidden', open)
        btnMobileSearch.setAttribute('aria-expanded', String(open))
        if (open) searchInput.focus()
    }

    btnMobileSearch.addEventListener('click', () => applyMobileSearch(!state.mobileSearchOpen))

    searchInput.addEventListener('input', (e) => {
        state.q = (e.target as HTMLInputElement).value.trim()
        if (!state.q && state.sort === 'relevance') state.sort = 'date'
        applySortPills()
        syncUrlState()
        if (searchTimer) clearTimeout(searchTimer)
        searchTimer = setTimeout(() => { void loadMessages({ forceScrollBottom: true }) }, 250)
    })

    // Sort pills
    el('#sort-pills').addEventListener('click', async (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-sort]')
        if (!btn) return
        state.sort = btn.dataset.sort as SortMode
        applySortPills()
        syncUrlState()
        await loadMessages({ forceScrollBottom: true })
    })

    // Scroll tracking + auto load older
    const scroller = el<HTMLElement>('#messages-scroll')
    scroller.addEventListener('scroll', () => {
        const distanceFromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight
        state.stickToBottom = distanceFromBottom < 80
        if (state.stickToBottom && state.newMessageCount > 0) {
            state.newMessageCount = 0
            updateNewMessagesBadge()
            void loadMessages({ silent: true, forceScrollBottom: true })
        }
        if (scroller.scrollTop < 40 && state.hasMoreOlder && !state.loadingOlder) {
            void loadMessages({ silent: true, loadOlder: true })
        }
    })

    el('#btn-load-older').addEventListener('click', () => {
        void loadMessages({ silent: true, loadOlder: true })
    })

    el('#btn-new-messages').addEventListener('click', () => {
        state.stickToBottom = true
        state.newMessageCount = 0
        updateNewMessagesBadge()
        void loadMessages({ silent: true, forceScrollBottom: true })
    })

    // Delegated message interactions (vote, reply, moderate, voter popover)
    const messagesList = el<HTMLElement>('#messages-list')

    // Keep scrolled to bottom when attachment images finish loading
    messagesList.addEventListener('load', (e) => {
        if ((e.target as HTMLElement)?.tagName === 'IMG' && state.stickToBottom) {
            scrollToBottom(false)
        }
    }, true)

    // Long-press on any bubble (mobile) opens the action pill instead of the lightbox
    let longPressTimer: ReturnType<typeof setTimeout> | null = null
    let longPressStartX = 0
    let longPressStartY = 0
    let suppressNextClickUntil = 0

    const cancelLongPress = () => {
        if (longPressTimer) {
            clearTimeout(longPressTimer)
            longPressTimer = null
        }
    }

    messagesList.addEventListener('touchstart', (e) => {
        if (e.touches.length !== 1) { cancelLongPress(); return }
        const bubble = (e.target as HTMLElement).closest<HTMLElement>('[data-bubble-id]')
        if (!bubble) return
        const id = Number(bubble.dataset.bubbleId)
        if (!Number.isInteger(id)) return

        const touch = e.touches[0]!
        longPressStartX = touch.clientX
        longPressStartY = touch.clientY
        cancelLongPress()
        longPressTimer = setTimeout(() => {
            longPressTimer = null
            suppressNextClickUntil = Date.now() + 600
            navigator.vibrate?.(10)
            state.activeMsgId = id
            renderMessages()
        }, 380)
    }, { passive: true })

    messagesList.addEventListener('touchmove', (e) => {
        if (!longPressTimer || e.touches.length !== 1) return
        const touch = e.touches[0]!
        if (Math.hypot(touch.clientX - longPressStartX, touch.clientY - longPressStartY) > 10) {
            cancelLongPress()
        }
    }, { passive: true })

    messagesList.addEventListener('touchend', cancelLongPress, { passive: true })
    messagesList.addEventListener('touchcancel', cancelLongPress, { passive: true })

    messagesList.addEventListener('contextmenu', (e) => {
        if (Date.now() < suppressNextClickUntil || (longPressTimer && (e.target as HTMLElement).closest('[data-bubble-id]'))) {
            e.preventDefault()
        }
    })

    messagesList.addEventListener('click', async (e) => {
        if (Date.now() < suppressNextClickUntil) {
            e.preventDefault()
            e.stopPropagation()
            return
        }

        const target = e.target as HTMLElement

        const toggleActionsBtn = target.closest<HTMLButtonElement>('[data-toggle-actions]')
        if (toggleActionsBtn) {
            e.stopPropagation()
            const id = Number(toggleActionsBtn.dataset.toggleActions)
            state.activeMsgId = state.activeMsgId === id ? null : id
            renderMessages()
            return
        }

        const attBtn = target.closest<HTMLElement>('[data-open-att-msg]')
        if (attBtn) {
            e.stopPropagation()
            openMessageAttachmentInLightbox(attBtn.dataset.openAttMsg!, attBtn.dataset.openAttId!)
            return
        }

        const voteCount = target.closest<HTMLElement>('.vote-count')
        if (voteCount) {
            e.stopPropagation()
            const voters = JSON.parse(voteCount.dataset.voters || '[]') as string[]
            showVoterPopover(voteCount, voters, voteCount.dataset.voteType || 'up')
            return
        }

        const voteBtn = target.closest<HTMLButtonElement>('[data-vote]')
        if (voteBtn) {
            const id = Number(voteBtn.dataset.id)
            const vote = Number(voteBtn.dataset.vote)
            const res = await api('POST', `/api/chat/messages/${id}/vote`, { vote })
            if (res.ok) await loadMessages({ silent: true })
            return
        }

        const replyOpenBtn = target.closest<HTMLButtonElement>('[data-reply-open]')
        if (replyOpenBtn) {
            const id = Number(replyOpenBtn.dataset.replyOpen)
            state.openReplyId = state.openReplyId === id ? null : id
            renderMessages()
            if (state.openReplyId !== null) {
                document.querySelector<HTMLTextAreaElement>(`[data-reply-input="${id}"]`)?.focus()
            }
            return
        }

        const replyCancelBtn = target.closest<HTMLButtonElement>('[data-reply-cancel]')
        if (replyCancelBtn) {
            const id = Number(replyCancelBtn.dataset.replyCancel)
            delete state.replyDrafts[id]
            state.openReplyId = null
            renderMessages()
            return
        }

        const modBtn = target.closest<HTMLButtonElement>('[data-mod-id]')
        if (modBtn) {
            const id = Number(modBtn.dataset.modId)
            const isCurrentlyHidden = modBtn.dataset.hidden === '1'
            const res = await api('PATCH', `/api/chat/messages/${id}/moderate`, { is_hidden: !isCurrentlyHidden })
            if (res.ok) await loadMessages({ silent: true })
            return
        }

        // Tap a bubble (especially on mobile) to reveal its action pill & timestamp
        if (!target.closest('a, button, form')) {
            const bubble = target.closest<HTMLElement>('[data-bubble-id]')
            if (bubble) {
                const id = Number(bubble.dataset.bubbleId)
                state.activeMsgId = state.activeMsgId === id ? null : id
                renderMessages()
            } else if (state.activeMsgId !== null) {
                state.activeMsgId = null
                renderMessages()
            }
        }
    })

    messagesList.addEventListener('input', (e) => {
        const input = (e.target as HTMLElement).closest<HTMLTextAreaElement>('[data-reply-input]')
        if (input) {
            state.replyDrafts[Number(input.dataset.replyInput)] = input.value
        }
    })

    messagesList.addEventListener('submit', async (e) => {
        const form = (e.target as HTMLElement).closest<HTMLFormElement>('[data-reply-form]')
        if (!form) return
        e.preventDefault()
        const parentId = Number(form.dataset.replyForm)
        const input = form.querySelector<HTMLTextAreaElement>(`[data-reply-input="${parentId}"]`)
        const content = input?.value.trim() || ''
        if (!content) return
        const res = await api('POST', '/api/chat/messages', {
            channel_slug: state.currentChannel,
            parent_id: parentId,
            content,
        })
        if (!res.ok) {
            alert(await apiError(res))
            return
        }
        delete state.replyDrafts[parentId]
        state.openReplyId = null
        await loadMessages({ silent: true })
    })

    messagesList.addEventListener('mouseover', (e) => {
        const vc = (e.target as HTMLElement).closest<HTMLElement>('.vote-count')
        if (vc) {
            const voters = JSON.parse(vc.dataset.voters || '[]') as string[]
            showVoterPopover(vc, voters, vc.dataset.voteType || 'up')
        }
    })
    messagesList.addEventListener('mouseout', (e) => {
        if ((e.target as HTMLElement).closest('.vote-count')) hideVoterPopover()
    })

    // Composer
    const messageInput = el<HTMLTextAreaElement>('#message-input')
    const attachMenu = el<HTMLElement>('#attach-menu')
    const btnAttach = el<HTMLButtonElement>('#btn-attach')
    const cameraInput = el<HTMLInputElement>('#chat-camera-input')
    const fileInput = el<HTMLInputElement>('#chat-file-input')

    const closeAttachMenu = () => {
        attachMenu.classList.add('hidden')
        btnAttach.setAttribute('aria-expanded', 'false')
    }

    btnAttach.addEventListener('click', (e) => {
        e.stopPropagation()
        const open = attachMenu.classList.toggle('hidden') === false
        btnAttach.setAttribute('aria-expanded', String(open))
        if (open) {
            el<HTMLElement>('#emoji-picker').classList.add('hidden')
            el<HTMLButtonElement>('#btn-emoji').setAttribute('aria-expanded', 'false')
        }
    })

    el('#btn-attach-camera').addEventListener('click', () => {
        closeAttachMenu()
        cameraInput.click()
    })

    el('#btn-attach-files').addEventListener('click', () => {
        closeAttachMenu()
        fileInput.click()
    })

    cameraInput.addEventListener('change', () => {
        if (cameraInput.files?.length) {
            addPendingFiles(cameraInput.files)
            cameraInput.value = ''
        }
    })

    fileInput.addEventListener('change', () => {
        if (fileInput.files?.length) {
            addPendingFiles(fileInput.files)
            fileInput.value = ''
        }
    })

    el('#pending-attachments').addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-remove-pending]')
        if (btn?.dataset.removePending) removePendingFile(btn.dataset.removePending)
    })

    // Paste images directly into composer
    messageInput.addEventListener('paste', (e) => {
        const items = Array.from(e.clipboardData?.items || [])
        const pasted = items
            .filter((item) => item.kind === 'file' && (item.type.startsWith('image/') || item.type === 'application/pdf'))
            .map((item) => item.getAsFile())
            .filter((f): f is File => f !== null)
        if (pasted.length > 0) {
            e.preventDefault()
            addPendingFiles(pasted)
        }
    })

    // Drag & drop images/PDFs onto messages or composer
    const dropTargets = [el<HTMLElement>('#messages-scroll'), el<HTMLElement>('#composer-drop-zone')]
    for (const zone of dropTargets) {
        zone.addEventListener('dragover', (e) => { e.preventDefault() })
        zone.addEventListener('drop', (e) => {
            e.preventDefault()
            if (e.dataTransfer?.files?.length) {
                addPendingFiles(e.dataTransfer.files)
            }
        })
    }

    const submitComposer = async () => {
        const content = messageInput.value.trim()
        const pending = [...state.pendingFiles]
        if (!content && pending.length === 0) return
        messageInput.value = ''
        messageInput.style.height = 'auto'
        clearPendingFiles(false) // postMessage will revoke preview URLs after upload
        await postMessage(content, pending)
    }

    el('#composer-form').addEventListener('submit', (e) => {
        e.preventDefault()
        void submitComposer()
    })

    messageInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            void submitComposer()
        }
    })

    messageInput.addEventListener('input', () => {
        messageInput.style.height = 'auto'
        messageInput.style.height = `${Math.min(messageInput.scrollHeight, 112)}px`
        syncSendButton()
    })

    // Emoji picker
    const emojiPicker = el<HTMLElement>('#emoji-picker')
    const btnEmoji = el<HTMLButtonElement>('#btn-emoji')
    emojiPicker.innerHTML = EMOJI_LIST.map((em) =>
        `<button type="button" data-emoji="${em}" class="text-xl leading-none p-1 rounded-lg hover:bg-gray-100 transition-colors">${em}</button>`,
    ).join('')

    btnEmoji.addEventListener('click', (e) => {
        e.stopPropagation()
        const open = emojiPicker.classList.toggle('hidden') === false
        btnEmoji.setAttribute('aria-expanded', String(open))
    })

    emojiPicker.addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-emoji]')
        if (!btn) return
        const emoji = btn.dataset.emoji!
        const start = messageInput.selectionStart ?? messageInput.value.length
        const end = messageInput.selectionEnd ?? messageInput.value.length
        messageInput.value = messageInput.value.slice(0, start) + emoji + messageInput.value.slice(end)
        const pos = start + emoji.length
        messageInput.setSelectionRange(pos, pos)
        syncSendButton()
        messageInput.focus()
        emojiPicker.classList.add('hidden')
        btnEmoji.setAttribute('aria-expanded', 'false')
    })

    document.addEventListener('click', (e) => {
        if (!emojiPicker.classList.contains('hidden') && !emojiPicker.contains(e.target as Node) && e.target !== btnEmoji) {
            emojiPicker.classList.add('hidden')
            btnEmoji.setAttribute('aria-expanded', 'false')
        }
        if (!attachMenu.classList.contains('hidden') && !attachMenu.contains(e.target as Node) && !btnAttach.contains(e.target as Node)) {
            closeAttachMenu()
        }
        if (!(e.target as HTMLElement).closest('.vote-count')) {
            hideVoterPopover()
        }
    })
}

// ── Boot ──────────────────────────────────────────────────────────────────────

async function boot(): Promise<void> {
    initSuiteMenu('chat')
    const user = await requireUser()
    if (!user) return

    state.user = user
    applyUserToHeader(user)

    const params = new URLSearchParams(location.search)
    const qChannel = params.get('channel')?.trim()
    if (qChannel) state.currentChannel = qChannel
    const qSort = params.get('sort')?.trim()
    if (qSort === 'date' || qSort === 'popularity' || qSort === 'relevance') state.sort = qSort
    const qSearch = params.get('q')?.trim()
    if (qSearch) {
        state.q = qSearch
        state.mobileSearchOpen = true
        el<HTMLInputElement>('#chat-search').value = qSearch
        el<HTMLElement>('#chat-search-wrap').classList.remove('hidden')
        el<HTMLElement>('#mobile-header-spacer').classList.add('hidden')
    }

    bindEvents()
    applySidebarLayout()
    applySortPills()
    syncSendButton()

    await loadChannels()
    el('#loading').classList.add('hidden')
    el('#workspace').classList.remove('hidden')
    await loadMessages({ forceScrollBottom: true })
    scheduleNextPoll()
}

void boot()
