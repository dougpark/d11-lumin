import { api, apiError } from './lib/api.ts'
import { escHtml, qs } from './lib/dom.ts'
import { applyUserToHeader, initSuiteMenu, requireUser, type CurrentUser } from './lib/session.ts'

// ── Types ─────────────────────────────────────────────────────────────────────

type ChatChannel = {
    id: number
    name: string
    slug: string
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

function syncSendButton(): void {
    const input = el<HTMLTextAreaElement>('#message-input')
    const btn = el<HTMLButtonElement>('#btn-send')
    btn.disabled = input.value.trim().length === 0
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

function renderReply(reply: ChatMessage): string {
    const isAi = reply.user_slug_prefix === 'lumin-ai'
    const initials = isAi ? 'AI' : avatarInitials(reply.user_full_name, reply.user_slug_prefix)
    const color = isAi ? '#7E22CE' : avatarColor(reply.user_slug_prefix || 'u')
    const isAdmin = state.user?.is_admin === 1
    const isPersisted = typeof reply.id === 'number'
    const hasTapbacks = reply.upvotes > 0 || reply.downvotes > 0
    const isActive = isPersisted && state.activeMsgId === reply.id
    const actionBtns = isPersisted ? renderActionButtons(reply, isAdmin, false) : ''

    return `
        <div class="group/reply ${hasTapbacks ? 'mt-3.5' : 'mt-1.5'} pl-2.5 border-l-2 ${isAi ? 'border-purple-200' : 'border-g-border/70'}">
            <div class="relative inline-block max-w-full">
                <div ${isPersisted ? `data-bubble-id="${reply.id}"` : ''} title="${escHtml(formatShortDateTime(reply.created_at))}"
                    class="relative min-w-0 max-w-full ${isAi ? 'chat-bubble-ai' : 'bg-[#F2F2F7] text-g-black'} chat-bubble-tail px-3.5 py-2 cursor-pointer md:cursor-auto">
                    ${renderTapbacks(reply, false)}
                    <div class="flex items-center gap-1.5 mb-0.5">
                        <span class="w-4 h-4 rounded-full text-white text-[9px] font-semibold inline-flex items-center justify-center flex-shrink-0"
                            style="background-color:${color}">${escHtml(initials)}</span>
                        <span class="text-[11px] font-semibold text-g-black/85">${escHtml(reply.user_full_name || reply.user_slug_prefix)}</span>
                        ${isAi ? '<span class="text-[9px] font-semibold px-1.5 py-0.2 rounded-full bg-purple-100/90 text-purple-700">AI</span>' : ''}
                    </div>
                    <div class="text-[15px] sm:text-sm whitespace-pre-wrap break-words leading-snug">${linkifyUrls(reply.content)}</div>
                </div>
                ${isPersisted ? `
                    <div class="hidden md:flex items-center gap-0.5 text-[11px] bg-white/95 border border-g-border/80 rounded-full px-1 py-0.5 shadow-xs absolute top-1/2 -translate-y-1/2 left-full ml-1.5 z-10 opacity-0 group-hover/reply:opacity-100 focus-within:opacity-100 transition-opacity whitespace-nowrap">${actionBtns}</div>` : ''}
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

        chunks.push(`
            <article class="group/msg ${rowSpacing}">
                ${senderLabel}
                <div class="flex ${isOwn ? 'justify-end' : 'justify-start'} gap-2 items-end">
                    ${avatarSlot}
                    <div class="max-w-[88%] sm:max-w-[76%] min-w-0 flex flex-col ${isOwn ? 'items-end' : 'items-start'}">
                        <div class="relative max-w-full">
                            <div ${isPersisted ? `data-bubble-id="${msg.id}"` : ''} title="${escHtml(formatShortDateTime(msg.created_at))}"
                                class="relative ${bubbleCls} px-3.5 py-1.5 text-[15px] sm:text-sm leading-snug cursor-pointer md:cursor-auto">
                                ${renderTapbacks(msg, isOwn)}
                                <div class="whitespace-pre-wrap break-words">${linkifyUrls(msg.content)}</div>
                            </div>
                            ${isPersisted ? `
                                <div class="hidden md:flex items-center gap-0.5 text-[11px] bg-white/95 border border-g-border/80 rounded-full px-1 py-0.5 shadow-xs absolute top-1/2 -translate-y-1/2 ${isOwn ? 'right-full mr-1.5' : 'left-full ml-1.5'} z-10 opacity-0 group-hover/msg:opacity-100 focus-within:opacity-100 transition-opacity whitespace-nowrap">${actionBtns}</div>` : ''}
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

function scrollToBottom(force = false): void {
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

        state.messages = fetched
        state.newMessageCount = 0
        updateNewMessagesBadge()
        state.hasMoreOlder = state.sort === 'date' && !state.q && state.messages.length < state.totalMessages
        updateMessageBounds()

        if (state.openReplyId !== null && !state.messages.some((m) => m.id === state.openReplyId)) {
            state.openReplyId = null
        }

        // Clear AI processing indicator once reply lands
        if (state.aiProcessing && state.currentChannel === 'ai' && state.messages.length > 0) {
            const last = state.messages[state.messages.length - 1]
            if (last?.replies?.length) {
                state.aiProcessing = false
                if (aiTimeout) { clearTimeout(aiTimeout); aiTimeout = null }
            }
        }

        renderMessages()
        el<HTMLElement>('#status-text').textContent = `${state.totalMessages} message${state.totalMessages === 1 ? '' : 's'}`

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

async function postMessage(content: string): Promise<void> {
    const tempId = `temp-${Date.now()}`
    const optimistic: ChatMessage = {
        id: tempId,
        content,
        upvotes: 0,
        downvotes: 0,
        is_hidden: 0,
        created_at: new Date().toISOString(),
        user_full_name: state.user?.full_name ?? null,
        user_slug_prefix: state.user?.slug_prefix || 'you',
        replies: [],
    }

    state.messages = [...state.messages, optimistic]
    if (state.currentChannel === 'ai') {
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

    const res = await api('POST', '/api/chat/messages', {
        channel_slug: state.currentChannel,
        content,
    })
    if (!res.ok) {
        state.messages = state.messages.filter((m) => m.id !== tempId)
        state.aiProcessing = false
        if (aiTimeout) { clearTimeout(aiTimeout); aiTimeout = null }
        renderMessages()
        alert(await apiError(res))
        return
    }

    await loadMessages({ silent: true, forceScrollBottom: true })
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

    messagesList.addEventListener('click', async (e) => {
        const target = e.target as HTMLElement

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
    const submitComposer = async () => {
        const content = messageInput.value.trim()
        if (!content) return
        messageInput.value = ''
        messageInput.style.height = 'auto'
        syncSendButton()
        await postMessage(content)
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
