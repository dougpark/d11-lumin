import { marked } from 'marked'
import { api, apiError } from './lib/api.ts'
import { escHtml, qs } from './lib/dom.ts'
import { applyUserToHeader, initSuiteMenu, type CurrentUser } from './lib/session.ts'

// ── Types ─────────────────────────────────────────────────────────────────────

type Bookmark = {
    id: number
    url: string
    slug: string
    title: string | null
    short_description: string | null
    favicon_url: string | null
    is_public: boolean
    is_archived: boolean
    hit_count: number
    last_accessed: string | null
    tag_list: string[]
    ai_tags: string[]
    ai_summary: string | null
    ai_synthesis: string | null
    ai_processed_at: string | null
    full_text: string | null
    full_text_status: string | null
    expires_at: string | null
    created_at: string
}

type TagCount = { tag: string; count: number }

type PaginationMeta = {
    total: number
    page: number
    per_page: number
    total_pages: number
}

// ── State ─────────────────────────────────────────────────────────────────────

const state = {
    user: null as CurrentUser | null,
    bookmarks: [] as Bookmark[],
    tags: [] as TagCount[],
    meta: { total: 0, page: 1, per_page: 25, total_pages: 1 } as PaginationMeta,
    activeTag: null as string | null,
    unreadOnly: false,
    includeArchived: false,
    search: '',
    sort: 'created_at',
    order: 'DESC',
    expandAllDescs: false,
    sidebarCollapsed: localStorage.getItem('lumin_app_sidebar_collapsed') === '1',
    // Bookmarklet / overlay popup state
    bookmarkletMode: false,
    popupMode: false,
    overlaySource: null as string | null,
    // Modal state
    modalMode: 'add' as 'add' | 'edit',
    editId: null as number | null,
    modalTags: [] as string[],
    modalAiTags: [] as string[],
    modalAiSummary: null as string | null,
    modalIsPublic: true,
    modalSelectedText: '',
    modalOriginalSlug: '',
}

let searchTimer: ReturnType<typeof setTimeout> | null = null
let slugTimer: ReturnType<typeof setTimeout> | null = null
let previewTimer: ReturnType<typeof setTimeout> | null = null
let toastTimer: ReturnType<typeof setTimeout> | null = null

// ── Helpers ───────────────────────────────────────────────────────────────────

const el = <T extends HTMLElement>(sel: string) => qs(sel) as T

function toast(msg: string, tone: 'ok' | 'error' = 'ok'): void {
    const node = el<HTMLElement>('#toast')
    node.textContent = msg
    node.className = 'fixed bottom-5 left-1/2 -translate-x-1/2 z-[60] text-white text-xs font-medium px-4 py-2.5 rounded-full shadow-lg ' +
        (tone === 'error' ? 'bg-red-600' : 'bg-g-black')
    node.classList.remove('hidden')
    if (toastTimer) clearTimeout(toastTimer)
    toastTimer = setTimeout(() => node.classList.add('hidden'), 2600)
}

function fmtDate(iso: string | null | undefined): string {
    if (!iso) return ''
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ''
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

function shortUrl(url: string, max = 56): string {
    try {
        const u = new URL(url)
        const s = u.hostname.replace(/^www\./, '') + (u.pathname !== '/' ? u.pathname : '')
        return s.length > max ? s.slice(0, max - 1) + '…' : s
    } catch {
        return url.slice(0, max)
    }
}

function mdToHtml(raw: string): string {
    try {
        const out = marked.parse(raw, { breaks: true, gfm: true })
        return typeof out === 'string' ? out : escHtml(raw)
    } catch {
        return escHtml(raw)
    }
}

function decodeHtml(str: string): string {
    const txt = document.createElement('textarea')
    txt.innerHTML = str
    return txt.value
}

function buildBookmarkletHref(): string {
    const base = location.origin
    return `javascript:(function(){var sel=window.getSelection?window.getSelection().toString().slice(0,2000):'';window.open('${base}/add?url='+encodeURIComponent(location.href)+'&title='+encodeURIComponent(document.title)+(sel?'&text='+encodeURIComponent(sel):''),'_blank','width=540,height=700,resizable=yes')})();`
}

function notifyOverlay(type: string, payload?: Record<string, unknown>): void {
    if (state.overlaySource !== 'homepage') return
    if (!window.opener || window.opener.closed) return
    try {
        window.opener.postMessage({
            source: 'lumin-app-overlay',
            overlaySource: state.overlaySource,
            type,
            ...(payload || {}),
        }, location.origin)
    } catch {
        // ignore cross-origin opener errors
    }
}

// ── Layout & Sidebar ──────────────────────────────────────────────────────────

function applySidebarLayout(): void {
    const pane = el<HTMLElement>('#pane-sidebar')
    const btn = el<HTMLButtonElement>('#btn-toggle-sidebar')
    pane.classList.toggle('lg:hidden', state.sidebarCollapsed)
    btn.classList.toggle('text-g-blue', !state.sidebarCollapsed)
    btn.classList.toggle('bg-blue-50', !state.sidebarCollapsed)
}

function openMobileSidebar(open: boolean): void {
    const pane = el<HTMLElement>('#pane-sidebar')
    const scrim = el<HTMLElement>('#sidebar-scrim')
    pane.classList.toggle('-translate-x-full', !open)
    pane.classList.toggle('translate-x-0', open)
    scrim.classList.toggle('hidden', !open)
}

// ── Data Loading ──────────────────────────────────────────────────────────────

async function loadBookmarks(page = 1): Promise<void> {
    const params = new URLSearchParams({
        page: String(page),
        per_page: '25',
        sort: state.sort,
        order: state.order,
    })
    if (state.activeTag) params.set('tag', state.activeTag)
    if (state.search.trim()) params.set('search', state.search.trim())
    if (state.includeArchived) params.set('archived', '1')
    if (state.unreadOnly) params.set('unread', '1')

    const res = await api('GET', `/api/bookmarks?${params.toString()}`)
    if (!res.ok) {
        toast(await apiError(res), 'error')
        return
    }
    const json = (await res.json()) as { data: Bookmark[]; meta: PaginationMeta }
    state.bookmarks = json.data || []
    state.meta = json.meta || { total: state.bookmarks.length, page, per_page: 25, total_pages: 1 }

    renderToolbar()
    renderBookmarks()
    renderPagination()
}

async function loadTags(): Promise<void> {
    const res = await api('GET', '/api/bookmarks/tags/all')
    if (!res.ok) return
    const json = (await res.json()) as { data: TagCount[] }
    state.tags = json.data || []
    el('#tags-total').textContent = String(state.tags.length)
    renderTagsList()
    populateTagDatalist()
}

// ── Rendering: Sidebar, Toolbar, Cards, Pagination ────────────────────────────

function renderSidebarNavState(): void {
    const setNav = (id: string, active: boolean) => {
        el(id).className = 'w-full flex items-center justify-between px-3 py-2 rounded-[10px] text-sm text-left transition-colors ' + (
            active ? 'bg-blue-50 text-g-blue font-semibold' : 'text-g-black hover:bg-[#F3F4F6] font-medium'
        )
    }
    setNav('#nav-all', !state.activeTag && !state.unreadOnly && !state.includeArchived)
    setNav('#nav-unread', state.unreadOnly)
    setNav('#nav-archived', state.includeArchived)
}

function renderTagsList(): void {
    const q = el<HTMLInputElement>('#tag-filter-input').value.trim().toLowerCase()
    const filtered = q ? state.tags.filter((t) => t.tag.toLowerCase().includes(q)) : state.tags
    const host = el<HTMLElement>('#tags-list')

    if (!filtered.length) {
        host.innerHTML = '<p class="px-2 py-3 text-xs text-g-gray">No tags found.</p>'
        return
    }

    host.innerHTML = filtered.map((t) => {
        const active = state.activeTag === t.tag
        return `
            <button type="button" data-select-tag="${escHtml(t.tag)}"
                class="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[8px] text-xs transition-colors text-left ${
                    active ? 'bg-blue-50 text-g-blue font-semibold' : 'text-g-black hover:bg-[#F3F4F6]'
                }">
                <span class="truncate">#${escHtml(t.tag)}</span>
                <span class="text-[11px] tabular-nums text-g-gray flex-shrink-0">${t.count}</span>
            </button>`
    }).join('')
}

function populateTagDatalist(): void {
    el('#tags-datalist').innerHTML = state.tags
        .map((t) => `<option value="${escHtml(t.tag)}"></option>`)
        .join('')
}

function renderToolbar(): void {
    renderSidebarNavState()
    const heading = state.activeTag
        ? `#${state.activeTag}`
        : state.unreadOnly
            ? 'Unread Bookmarks'
            : state.includeArchived
                ? 'All + Archived'
                : 'All Bookmarks'
    el('#list-heading').textContent = heading
    el('#list-count').textContent = `${state.meta.total} link${state.meta.total === 1 ? '' : 's'}`
    if (!state.activeTag && !state.unreadOnly && !state.includeArchived && !state.search) {
        el('#nav-all-count').textContent = String(state.meta.total)
    }

    el('#btn-share-tag').classList.toggle('hidden', !state.activeTag)
    el('#btn-rename-tag').classList.toggle('hidden', !state.activeTag)
    el('#btn-toggle-descs').textContent = state.expandAllDescs ? 'Collapse' : 'Expand'

    const chips: string[] = []
    if (state.activeTag) {
        chips.push(`<button type="button" data-clear-tag class="inline-flex items-center gap-1 text-[11px] font-medium bg-blue-50 text-g-blue border border-blue-100 px-2.5 py-0.5 rounded-full">#${escHtml(state.activeTag)} ×</button>`)
    }
    if (state.search) {
        chips.push(`<button type="button" data-clear-search class="inline-flex items-center gap-1 text-[11px] font-medium bg-gray-100 text-g-black border border-g-border px-2.5 py-0.5 rounded-full">“${escHtml(state.search)}” ×</button>`)
    }
    el('#active-filter-chips').innerHTML = chips.join('')
}

function renderBookmarks(): void {
    const host = el<HTMLElement>('#bookmarks-list')
    if (!state.bookmarks.length) {
        host.innerHTML = `
            <div class="bg-white border border-g-border rounded-[16px] text-center py-16 px-6 text-g-gray">
                <p class="text-sm font-semibold text-g-black">No bookmarks found</p>
                <p class="text-xs mt-1">${state.search || state.activeTag ? 'Try clearing your search or tag filter.' : 'Click + Add to save your first bookmark.'}</p>
            </div>`
        return
    }

    const isAdmin = state.user?.is_admin === 1

    host.innerHTML = state.bookmarks.map((b) => {
        const fullShortLink = `${location.origin}/go/${encodeURIComponent(b.slug)}`
        const shortDisplay = `d11.me/go/${b.slug}`
        const tags = Array.isArray(b.tag_list) ? b.tag_list : []
        const aiTags = Array.isArray(b.ai_tags) ? b.ai_tags : []
        const isBlogged = tags.includes('blog')

        const favicon = b.favicon_url
            ? `<img src="${escHtml(b.favicon_url)}" alt="" class="hidden sm:block w-5 h-5 rounded-[4px] object-contain flex-shrink-0 mt-0.5" loading="lazy" onerror="this.style.display='none'">`
            : `<span class="hidden sm:flex w-5 h-5 rounded-[4px] bg-blue-50 text-g-blue items-center justify-center flex-shrink-0 mt-0.5 text-[10px] font-bold">L</span>`

        const badges: string[] = []
        badges.push(b.is_public
            ? '<span class="text-[10px] font-medium px-2 py-0.5 rounded-full bg-green-50 text-green-700 border border-green-100">Public</span>'
            : '<span class="text-[10px] font-medium px-2 py-0.5 rounded-full bg-gray-100 text-g-gray border border-g-border">Private</span>')
        if (b.is_archived) {
            badges.push('<span class="text-[10px] font-medium px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-100">Archived</span>')
        }
        if (b.ai_processed_at) {
            badges.push('<span class="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-purple-50 text-purple-700 border border-purple-100" title="AI enriched">✦</span>')
        }
        if (b.full_text_status === 'completed') {
            badges.push(`<button type="button" data-open-ft="${b.id}" class="text-[10px] font-mono font-medium px-1.5 py-0.5 rounded-full bg-blue-50 text-g-blue hover:bg-blue-100 transition-colors" title="View full text">ft</button>`)
        }

        const hasOriginal = Boolean(b.short_description || tags.length)
        const tagsHtml = tags.map((t) =>
            `<button type="button" data-select-tag="${escHtml(t)}" class="text-[11px] bg-[#F3F4F6] hover:bg-blue-50 hover:text-g-blue text-g-gray px-2 py-0.5 rounded-full transition-colors">#${escHtml(t)}</button>`,
        ).join('')
        const aiTagsHtml = aiTags.map((t) =>
            `<span class="text-[11px] bg-purple-50 text-purple-700 border border-purple-100 px-2 py-0.5 rounded-full">#${escHtml(t)}</span>`,
        ).join('')

        return `
            <article data-bm-id="${b.id}" class="bg-white border border-g-border hover:border-g-blue/60 rounded-[14px] p-3.5 sm:p-4 transition-colors shadow-xs">
                <div class="flex items-start sm:gap-3">
                    ${favicon}
                    <div class="flex-1 min-w-0">
                        <div class="flex items-start justify-between gap-2">
                            <a href="${escHtml(fullShortLink)}" target="_blank" rel="noopener noreferrer"
                                class="text-sm font-semibold text-g-black hover:text-g-blue leading-snug break-words">
                                ${escHtml(b.title || b.url)}
                            </a>

                            <!-- Mobile overflow button (< sm) -->
                            <button type="button" data-open-sheet="${b.id}" aria-label="Bookmark actions"
                                class="sm:hidden flex-shrink-0 p-1.5 -mr-1.5 -mt-1 rounded-full text-g-gray hover:bg-gray-100">
                                <svg class="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
                                    <path d="M10 6a2 2 0 110-4 2 2 0 010 4zm0 6a2 2 0 110-4 2 2 0 010 4zm0 6a2 2 0 110-4 2 2 0 010 4z" />
                                </svg>
                            </button>

                            <!-- Desktop inline actions (sm+) -->
                            <div class="hidden sm:flex items-center gap-1 flex-shrink-0 text-xs">
                                <button type="button" data-copy-link="${escHtml(fullShortLink)}" title="Copy ${escHtml(shortDisplay)}"
                                    class="px-2 py-1 rounded-full border border-g-border text-g-gray hover:border-g-blue hover:text-g-blue transition-colors">Copy</button>
                                <button type="button" data-edit-bm="${b.id}"
                                    class="px-2 py-1 rounded-full border border-g-border text-g-gray hover:border-g-blue hover:text-g-blue transition-colors">Edit</button>
                                <button type="button" data-toggle-pub="${b.id}"
                                    class="px-2 py-1 rounded-full border border-g-border text-g-gray hover:border-g-blue hover:text-g-blue transition-colors">${b.is_public ? 'Make Private' : 'Make Public'}</button>
                                ${isAdmin && !isBlogged ? `<button type="button" data-send-blog="${b.id}"
                                    class="px-2 py-1 rounded-full border border-purple-200 text-purple-700 hover:bg-purple-50 transition-colors">→ Blog</button>` : ''}
                                <button type="button" data-toggle-arch="${b.id}"
                                    class="px-2 py-1 rounded-full border border-g-border text-g-gray hover:border-amber-400 hover:text-amber-700 transition-colors">${b.is_archived ? 'Unarchive' : 'Archive'}</button>
                                <button type="button" data-delete-bm="${b.id}"
                                    class="px-2 py-1 rounded-full border border-red-200 text-red-500 hover:bg-red-50 transition-colors">Delete</button>
                            </div>
                        </div>

                        <!-- Meta line -->
                        <div class="flex items-center flex-wrap gap-x-2 gap-y-1 mt-1 text-xs text-g-gray">
                            <button type="button" data-copy-link="${escHtml(fullShortLink)}"
                                class="font-mono text-g-blue hover:underline">${escHtml(shortDisplay)}</button>
                            <span class="text-g-border">•</span>
                            <a href="${escHtml(b.url)}" target="_blank" rel="noopener noreferrer"
                                class="hover:text-g-blue hover:underline truncate max-w-[240px]" title="${escHtml(b.url)}">${escHtml(shortUrl(b.url))}</a>
                            ${b.hit_count ? `<span>• ${b.hit_count} click${b.hit_count === 1 ? '' : 's'}</span>` : ''}
                            ${b.created_at ? `<span>• ${escHtml(fmtDate(b.created_at))}</span>` : ''}
                            ${badges.join('')}
                            ${hasOriginal ? `<button type="button" data-toggle-src="${b.id}" class="text-[10px] font-mono text-amber-600 bg-amber-50 hover:bg-amber-100 px-1.5 py-0.5 rounded transition-colors">src</button>` : ''}
                        </div>

                        <!-- AI Summary & Synthesis -->
                        ${b.ai_summary ? `<p class="text-xs text-purple-700/90 italic mt-2 leading-relaxed">${escHtml(b.ai_summary)}</p>` : ''}
                        ${b.ai_synthesis ? `<div class="md-content text-xs text-blue-800 border-l-2 border-blue-200 pl-2.5 mt-2 leading-relaxed">${mdToHtml(b.ai_synthesis)}</div>` : ''}
                        ${aiTagsHtml ? `<div class="flex flex-wrap gap-1 mt-2">${aiTagsHtml}</div>` : ''}

                        <!-- Expandable Description + User Tags -->
                        ${hasOriginal ? `
                            <div data-src-panel="${b.id}" class="${state.expandAllDescs ? '' : 'hidden'} mt-2.5 pt-2 border-t border-dashed border-g-border/80 space-y-1.5">
                                ${b.short_description ? `<div class="md-content text-xs text-g-gray leading-relaxed">${mdToHtml(b.short_description)}</div>` : ''}
                                ${tagsHtml ? `<div class="flex flex-wrap gap-1">${tagsHtml}</div>` : ''}
                            </div>` : ''}
                    </div>
                </div>
            </article>`
    }).join('')
}

function renderPagination(): void {
    const host = el<HTMLElement>('#pagination')
    const { page, total_pages } = state.meta
    if (total_pages <= 1) {
        host.classList.add('hidden')
        host.innerHTML = ''
        return
    }
    host.classList.remove('hidden')
    host.innerHTML = `
        <button type="button" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}
            class="text-xs font-medium px-3.5 py-1.5 rounded-full bg-white border border-g-border hover:border-g-blue disabled:opacity-40">← Prev</button>
        <span class="text-xs text-g-gray px-2">Page ${page} of ${total_pages}</span>
        <button type="button" data-page="${page + 1}" ${page >= total_pages ? 'disabled' : ''}
            class="text-xs font-medium px-3.5 py-1.5 rounded-full bg-white border border-g-border hover:border-g-blue disabled:opacity-40">Next →</button>`
}

// ── Add / Edit Modal ──────────────────────────────────────────────────────────

function renderModalPublicBtn(): void {
    const btn = el<HTMLButtonElement>('#btn-toggle-public')
    btn.textContent = state.modalIsPublic ? 'Public' : 'Private'
    btn.className = 'w-full py-2 px-3 rounded-[12px] border text-xs font-semibold transition-colors ' + (
        state.modalIsPublic
            ? 'border-green-200 bg-green-50 text-green-700'
            : 'border-g-border bg-gray-100 text-g-gray'
    )
}

function renderModalTags(): void {
    el('#m-tags-chips').innerHTML = state.modalTags.map((t) => `
        <span class="inline-flex items-center gap-1 text-xs bg-blue-50 text-g-blue border border-blue-100 px-2.5 py-0.5 rounded-full">
            #${escHtml(t)}
            <button type="button" data-m-rem-tag="${escHtml(t)}" class="hover:text-red-500">×</button>
        </span>`).join('')
}

function renderModalAiBox(): void {
    const box = el<HTMLElement>('#m-ai-box')
    if (!state.modalAiSummary && !state.modalAiTags.length) {
        box.classList.add('hidden')
        return
    }
    box.classList.remove('hidden')
    el('#m-ai-summary').textContent = state.modalAiSummary || ''
    el('#m-ai-tags').innerHTML = state.modalAiTags.map((t) => `
        <span class="inline-flex items-center gap-1 text-[11px] bg-white text-purple-700 border border-purple-200 px-2 py-0.5 rounded-full">
            #${escHtml(t)}
            <button type="button" data-m-rem-ai-tag="${escHtml(t)}" class="hover:text-red-500">×</button>
        </span>`).join('')
}

function openAddModal(pre?: { url?: string; title?: string; desc?: string; text?: string }): void {
    state.modalMode = 'add'
    state.editId = null
    state.modalOriginalSlug = ''
    state.modalTags = []
    state.modalAiTags = []
    state.modalAiSummary = null
    state.modalIsPublic = true
    state.modalSelectedText = pre?.text || ''

    el('#bm-modal-title').textContent = 'Add Bookmark'
    el('#btn-submit-bm').textContent = 'Save Bookmark'
    el<HTMLInputElement>('#m-url').value = pre?.url || ''
    el<HTMLInputElement>('#m-slug').value = ''
    el('#slug-live').textContent = '…'
    el('#slug-status').textContent = ''
    el<HTMLInputElement>('#m-title').value = pre?.title || ''
    el<HTMLTextAreaElement>('#m-desc').value = pre?.desc || ''
    el<HTMLInputElement>('#m-expires').value = ''
    el('#m-form-error').classList.add('hidden')

    renderModalPublicBtn()
    renderModalTags()
    renderModalAiBox()
    el('#modal-bookmark').classList.remove('hidden')
    el<HTMLInputElement>('#m-url').focus()

    if (pre?.url) {
        void checkUrlDuplicate(pre.url)
        void fetchPreview().then(() => doAiEnrich())
    }
}

function openEditModal(b: Bookmark): void {
    state.modalMode = 'edit'
    state.editId = b.id
    state.modalOriginalSlug = b.slug
    state.modalTags = Array.isArray(b.tag_list) ? [...b.tag_list] : []
    state.modalAiTags = Array.isArray(b.ai_tags) ? [...b.ai_tags] : []
    state.modalAiSummary = b.ai_summary || null
    state.modalIsPublic = Boolean(b.is_public)
    state.modalSelectedText = ''

    el('#bm-modal-title').textContent = 'Edit Bookmark'
    el('#btn-submit-bm').textContent = 'Save Changes'
    el<HTMLInputElement>('#m-url').value = b.url
    el<HTMLInputElement>('#m-slug').value = b.slug
    el('#slug-live').textContent = b.slug
    el('#slug-status').textContent = ''
    el<HTMLInputElement>('#m-title').value = decodeHtml(b.title || '')
    el<HTMLTextAreaElement>('#m-desc').value = decodeHtml(b.short_description || '')
    el<HTMLInputElement>('#m-expires').value = b.expires_at ? b.expires_at.slice(0, 10) : ''
    el('#m-form-error').classList.add('hidden')

    renderModalPublicBtn()
    renderModalTags()
    renderModalAiBox()
    el('#modal-bookmark').classList.remove('hidden')
}

function closeBookmarkModal(): void {
    el('#modal-bookmark').classList.add('hidden')
    notifyOverlay('modal-closed')
    if (state.bookmarkletMode || state.popupMode) window.close()
}

async function checkSlugAvailability(slug: string): Promise<void> {
    const status = el<HTMLElement>('#slug-status')
    if (!slug) { status.textContent = ''; return }
    if (!/^[a-z0-9_-]{1,64}$/.test(slug)) {
        status.textContent = 'Invalid'
        status.className = 'absolute right-3 top-1/2 -translate-y-1/2 text-xs font-medium text-red-500'
        return
    }
    if (state.modalMode === 'edit' && slug === state.modalOriginalSlug) {
        status.textContent = 'Current'
        status.className = 'absolute right-3 top-1/2 -translate-y-1/2 text-xs font-medium text-g-gray'
        return
    }
    const res = await api('GET', `/api/bookmarks/check-slug/availability?q=${encodeURIComponent(slug)}`)
    if (!res.ok) return
    const { available } = (await res.json()) as { available: boolean }
    status.textContent = available ? '✓ Available' : '✗ Taken'
    status.className = 'absolute right-3 top-1/2 -translate-y-1/2 text-xs font-medium ' +
        (available ? 'text-green-600' : 'text-red-500')
}

async function checkUrlDuplicate(url: string): Promise<void> {
    if (state.modalMode !== 'add') return
    try { new URL(url) } catch { return }
    const res = await api('GET', `/api/bookmarks/check-url?url=${encodeURIComponent(url)}`)
    if (!res.ok) return
    const data = (await res.json()) as { exists?: boolean; bookmark?: Bookmark }
    if (data.exists && data.bookmark) {
        openEditModal(data.bookmark)
        toast('Already saved — switched to editing existing bookmark.')
    }
}

async function fetchPreview(): Promise<void> {
    const url = el<HTMLInputElement>('#m-url').value.trim()
    try { new URL(url) } catch { return }
    const res = await api('GET', `/api/bookmarks/preview/fetch?url=${encodeURIComponent(url)}`)
    if (!res.ok) return
    const data = (await res.json()) as { title?: string; short_description?: string; suggested_slug?: string }
    if (data.title && !el<HTMLInputElement>('#m-title').value.trim()) {
        el<HTMLInputElement>('#m-title').value = decodeHtml(data.title)
    }
    if (data.short_description && !el<HTMLTextAreaElement>('#m-desc').value.trim()) {
        el<HTMLTextAreaElement>('#m-desc').value = decodeHtml(data.short_description)
    }
    if (data.suggested_slug && !el<HTMLInputElement>('#m-slug').value.trim()) {
        el<HTMLInputElement>('#m-slug').value = data.suggested_slug
        el('#slug-live').textContent = data.suggested_slug
        void checkSlugAvailability(data.suggested_slug)
    }
}

async function doAiEnrich(): Promise<void> {
    const url = el<HTMLInputElement>('#m-url').value.trim()
    const title = el<HTMLInputElement>('#m-title').value.trim()
    if (!url && !title) return

    const btn = el<HTMLButtonElement>('#btn-ai-enrich')
    const label = el<HTMLElement>('#ai-enrich-label')
    btn.disabled = true
    label.textContent = 'Enriching…'
    try {
        const res = await api('POST', '/api/ai/enrich', {
            url,
            title,
            short_description: el<HTMLTextAreaElement>('#m-desc').value.trim(),
            selected_text: state.modalSelectedText.slice(0, 300),
        })
        if (!res.ok) throw new Error(await apiError(res))
        const data = (await res.json()) as { ai_summary?: string | null; ai_tags?: string[] }
        state.modalAiSummary = data.ai_summary || null
        state.modalAiTags = Array.isArray(data.ai_tags) ? data.ai_tags : []
        renderModalAiBox()
    } catch {
        toast('AI enrich failed', 'error')
    } finally {
        btn.disabled = false
        label.textContent = 'AI Enrich'
    }
}

// ── Share Tag & Rename Tag Modals ─────────────────────────────────────────────

async function openShareTagModal(tag: string): Promise<void> {
    el('#share-tag-name').textContent = `#${tag}`
    el('#share-tag-body').innerHTML = '<p class="text-xs text-g-gray">Checking status…</p>'
    el('#modal-share-tag').classList.remove('hidden')

    const res = await api('GET', `/api/bookmarks/share-tag/${encodeURIComponent(tag)}`)
    const data = res.ok ? ((await res.json()) as { shared?: boolean; url?: string | null }) : { shared: false }
    renderShareTagBody(tag, Boolean(data.shared), data.url || null)
}

function renderShareTagBody(tag: string, shared: boolean, url: string | null): void {
    const body = el<HTMLElement>('#share-tag-body')
    if (shared && url) {
        body.innerHTML = `
            <div class="bg-[#F8F9FA] border border-g-border rounded-[12px] p-3 text-xs font-mono text-g-blue break-all">${escHtml(url)}</div>
            <div class="flex items-center gap-2">
                <button type="button" data-copy-share-url="${escHtml(url)}"
                    class="flex-1 text-xs font-semibold bg-g-blue hover:bg-blue-600 text-white py-2 rounded-full">Copy Share Link</button>
                <button type="button" data-disable-share="${escHtml(tag)}"
                    class="text-xs font-medium border border-red-200 text-red-500 hover:bg-red-50 px-4 py-2 rounded-full">Stop Sharing</button>
            </div>`
    } else {
        body.innerHTML = `
            <button type="button" data-enable-share="${escHtml(tag)}"
                class="w-full text-xs font-semibold bg-g-blue hover:bg-blue-600 text-white py-2.5 rounded-full">
                Enable Public Share Page
            </button>`
    }
}

// ── Mobile Action Sheet ───────────────────────────────────────────────────────

function openActionSheet(b: Bookmark): void {
    const fullShortLink = `${location.origin}/go/${encodeURIComponent(b.slug)}`
    const isAdmin = state.user?.is_admin === 1
    const isBlogged = (Array.isArray(b.tag_list) ? b.tag_list : []).includes('blog')

    el('#action-sheet-title').textContent = b.title || b.url
    const items: Array<{ action: string; label: string; value?: string; danger?: boolean }> = [
        { action: 'copy', label: `Copy short link (d11.me/go/${b.slug})`, value: fullShortLink },
        { action: 'edit', label: 'Edit bookmark' },
        { action: 'pub', label: b.is_public ? 'Make Private' : 'Make Public' },
        ...(isAdmin && !isBlogged ? [{ action: 'blog', label: 'Send to Blog draft' }] : []),
        { action: 'arch', label: b.is_archived ? 'Unarchive' : 'Archive' },
        { action: 'del', label: 'Delete bookmark', danger: true },
    ]

    el('#action-sheet-list').innerHTML = items.map((it) => `
        <button type="button" data-sheet-act="${it.action}" data-sheet-id="${b.id}" data-sheet-val="${escHtml(it.value || '')}"
            class="w-full text-left px-5 py-3.5 text-sm font-medium hover:bg-[#F8F9FA] ${it.danger ? 'text-red-500' : 'text-g-black'}">
            ${escHtml(it.label)}
        </button>`).join('')
    el('#action-sheet-scrim').classList.remove('hidden')
}

function closeActionSheet(): void {
    el('#action-sheet-scrim').classList.add('hidden')
}

// ── Bookmark Mutations ────────────────────────────────────────────────────────

async function togglePublic(b: Bookmark): Promise<void> {
    const res = await api('PATCH', `/api/bookmarks/${b.id}`, { is_public: !b.is_public })
    if (!res.ok) { toast(await apiError(res), 'error'); return }
    toast(b.is_public ? 'Marked private' : 'Marked public')
    await loadBookmarks(state.meta.page)
}

async function toggleArchive(b: Bookmark): Promise<void> {
    const res = await api('PATCH', `/api/bookmarks/${b.id}`, { is_archived: !b.is_archived })
    if (!res.ok) { toast(await apiError(res), 'error'); return }
    toast(b.is_archived ? 'Restored' : 'Archived')
    await loadBookmarks(state.meta.page)
}

async function sendToBlog(b: Bookmark): Promise<void> {
    const res = await api('POST', `/api/bookmarks/${b.id}/blog-post`)
    if (!res.ok) { toast(await apiError(res), 'error'); return }
    toast('Blog draft created in Notes!')
    await Promise.all([loadBookmarks(state.meta.page), loadTags()])
}

async function deleteBookmark(b: Bookmark): Promise<void> {
    if (!confirm(`Delete "${b.title || b.url}"?`)) return
    const res = await api('DELETE', `/api/bookmarks/${b.id}`)
    if (!res.ok) { toast(await apiError(res), 'error'); return }
    toast('Bookmark deleted')
    await Promise.all([loadBookmarks(state.meta.page), loadTags()])
}

// ── Event Wiring ──────────────────────────────────────────────────────────────

function syncSearchInputs(value: string): void {
    state.search = value
    const d = el<HTMLInputElement>('#search-desktop')
    const m = el<HTMLInputElement>('#search-mobile')
    if (d.value !== value) d.value = value
    if (m.value !== value) m.value = value
    if (searchTimer) clearTimeout(searchTimer)
    searchTimer = setTimeout(() => { void loadBookmarks(1) }, 240)
}

function bindEvents(): void {
    // Sidebar toggles
    el('#btn-toggle-sidebar').addEventListener('click', () => {
        state.sidebarCollapsed = !state.sidebarCollapsed
        localStorage.setItem('lumin_app_sidebar_collapsed', state.sidebarCollapsed ? '1' : '0')
        applySidebarLayout()
    })
    el('#btn-mobile-sidebar').addEventListener('click', () => openMobileSidebar(true))
    el('#btn-close-sidebar').addEventListener('click', () => openMobileSidebar(false))
    el('#sidebar-scrim').addEventListener('click', () => openMobileSidebar(false))

    // Mobile search bar toggle + synced search inputs
    el('#btn-mobile-search').addEventListener('click', () => {
        const bar = el('#mobile-search-bar')
        const opened = bar.classList.toggle('hidden') === false
        if (opened) el<HTMLInputElement>('#search-mobile').focus()
    })
    el<HTMLInputElement>('#search-desktop').addEventListener('input', (e) => syncSearchInputs((e.target as HTMLInputElement).value))
    el<HTMLInputElement>('#search-mobile').addEventListener('input', (e) => syncSearchInputs((e.target as HTMLInputElement).value))

    // Add button
    el('#btn-add-bookmark').addEventListener('click', () => openAddModal())

    // Sidebar views
    el('#nav-all').addEventListener('click', () => {
        state.activeTag = null
        state.unreadOnly = false
        state.includeArchived = false
        openMobileSidebar(false)
        void loadBookmarks(1)
    })
    el('#nav-unread').addEventListener('click', () => {
        state.activeTag = null
        state.unreadOnly = !state.unreadOnly
        state.includeArchived = false
        openMobileSidebar(false)
        void loadBookmarks(1)
    })
    el('#nav-archived').addEventListener('click', () => {
        state.activeTag = null
        state.unreadOnly = false
        state.includeArchived = !state.includeArchived
        openMobileSidebar(false)
        void loadBookmarks(1)
    })

    // Tag filter & selection
    el<HTMLInputElement>('#tag-filter-input').addEventListener('input', renderTagsList)
    el('#tags-list').addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-select-tag]')
        if (!btn) return
        const tag = btn.dataset.selectTag!
        state.activeTag = state.activeTag === tag ? null : tag
        openMobileSidebar(false)
        renderTagsList()
        void loadBookmarks(1)
    })

    // Toolbar controls
    el('#active-filter-chips').addEventListener('click', (e) => {
        const t = e.target as HTMLElement
        if (t.closest('[data-clear-tag]')) {
            state.activeTag = null
            renderTagsList()
            void loadBookmarks(1)
        } else if (t.closest('[data-clear-search]')) {
            syncSearchInputs('')
        }
    })
    el<HTMLSelectElement>('#sort-select').addEventListener('change', (e) => {
        const [sort, order] = (e.target as HTMLSelectElement).value.split(':')
        state.sort = sort || 'created_at'
        state.order = order || 'DESC'
        void loadBookmarks(1)
    })
    el('#btn-toggle-descs').addEventListener('click', () => {
        state.expandAllDescs = !state.expandAllDescs
        renderToolbar()
        renderBookmarks()
    })
    el('#btn-share-tag').addEventListener('click', () => {
        if (state.activeTag) void openShareTagModal(state.activeTag)
    })
    el('#btn-rename-tag').addEventListener('click', () => {
        if (!state.activeTag) return
        el('#rename-tag-old').textContent = `#${state.activeTag}`
        el<HTMLInputElement>('#rename-tag-input').value = state.activeTag
        el('#rename-tag-warn').classList.add('hidden')
        el('#rename-tag-error').classList.add('hidden')
        el('#modal-rename-tag').classList.remove('hidden')
        el<HTMLInputElement>('#rename-tag-input').focus()
    })

    // Tools: bookmarklet, export, import
    el('#btn-copy-bookmarklet').addEventListener('click', async () => {
        await navigator.clipboard.writeText(buildBookmarkletHref())
        toast('Bookmarklet copied!')
    })
    el('#btn-export-json').addEventListener('click', async () => {
        const res = await api('GET', '/api/bookmarks/export')
        if (!res.ok) { toast('Export failed', 'error'); return }
        const blob = await res.blob()
        const a = document.createElement('a')
        a.href = URL.createObjectURL(blob)
        a.download = `lumin-bookmarks-${new Date().toISOString().slice(0, 10)}.json`
        a.click()
        URL.revokeObjectURL(a.href)
    })
    const importInput = el<HTMLInputElement>('#import-file-input')
    el('#btn-import-json').addEventListener('click', () => importInput.click())
    importInput.addEventListener('change', async () => {
        const file = importInput.files?.[0]
        importInput.value = ''
        if (!file) return
        try {
            const parsed = JSON.parse(await file.text()) as { bookmarks?: unknown[] } | unknown[]
            const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed.bookmarks) ? parsed.bookmarks : []
            if (!arr.length) { toast('No bookmarks found in JSON', 'error'); return }
            let imported = 0
            let skipped = 0
            for (let i = 0; i < arr.length; i += 100) {
                const res = await api('POST', '/api/bookmarks/import', { bookmarks: arr.slice(i, i + 100) })
                if (res.ok) {
                    const data = (await res.json()) as { imported?: number; skipped?: number }
                    imported += data.imported || 0
                    skipped += data.skipped || 0
                }
            }
            toast(`Imported ${imported} (${skipped} skipped)`)
            await Promise.all([loadBookmarks(1), loadTags()])
        } catch {
            toast('Invalid JSON file', 'error')
        }
    })

    // Bookmark list delegated actions
    el('#bookmarks-list').addEventListener('click', async (e) => {
        const t = e.target as HTMLElement

        const copyBtn = t.closest<HTMLButtonElement>('[data-copy-link]')
        if (copyBtn) {
            await navigator.clipboard.writeText(copyBtn.dataset.copyLink!)
            toast('Short link copied!')
            return
        }

        const tagBtn = t.closest<HTMLButtonElement>('[data-select-tag]')
        if (tagBtn) {
            state.activeTag = tagBtn.dataset.selectTag!
            renderTagsList()
            void loadBookmarks(1)
            return
        }

        const srcBtn = t.closest<HTMLButtonElement>('[data-toggle-src]')
        if (srcBtn) {
            document.querySelector(`[data-src-panel="${srcBtn.dataset.toggleSrc}"]`)?.classList.toggle('hidden')
            return
        }

        const ftBtn = t.closest<HTMLButtonElement>('[data-open-ft]')
        if (ftBtn) {
            const b = state.bookmarks.find((x) => x.id === Number(ftBtn.dataset.openFt))
            if (b) {
                el('#ft-title').textContent = b.title || b.url
                el('#ft-body').textContent = b.full_text || ''
                el('#modal-fulltext').classList.remove('hidden')
            }
            return
        }

        const sheetBtn = t.closest<HTMLButtonElement>('[data-open-sheet]')
        if (sheetBtn) {
            const b = state.bookmarks.find((x) => x.id === Number(sheetBtn.dataset.openSheet))
            if (b) openActionSheet(b)
            return
        }

        const editBtn = t.closest<HTMLButtonElement>('[data-edit-bm]')
        if (editBtn) {
            const b = state.bookmarks.find((x) => x.id === Number(editBtn.dataset.editBm))
            if (b) openEditModal(b)
            return
        }

        const pubBtn = t.closest<HTMLButtonElement>('[data-toggle-pub]')
        if (pubBtn) {
            const b = state.bookmarks.find((x) => x.id === Number(pubBtn.dataset.togglePub))
            if (b) await togglePublic(b)
            return
        }

        const blogBtn = t.closest<HTMLButtonElement>('[data-send-blog]')
        if (blogBtn) {
            const b = state.bookmarks.find((x) => x.id === Number(blogBtn.dataset.sendBlog))
            if (b) await sendToBlog(b)
            return
        }

        const archBtn = t.closest<HTMLButtonElement>('[data-toggle-arch]')
        if (archBtn) {
            const b = state.bookmarks.find((x) => x.id === Number(archBtn.dataset.toggleArch))
            if (b) await toggleArchive(b)
            return
        }

        const delBtn = t.closest<HTMLButtonElement>('[data-delete-bm]')
        if (delBtn) {
            const b = state.bookmarks.find((x) => x.id === Number(delBtn.dataset.deleteBm))
            if (b) await deleteBookmark(b)
        }
    })

    // Pagination
    el('#pagination').addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-page]')
        if (!btn || btn.disabled) return
        void loadBookmarks(Number(btn.dataset.page))
        window.scrollTo({ top: 0, behavior: 'smooth' })
    })

    // Mobile Action Sheet
    el('#btn-close-sheet').addEventListener('click', closeActionSheet)
    el('#action-sheet-scrim').addEventListener('click', (e) => {
        if (e.target === e.currentTarget) closeActionSheet()
    })
    el('#action-sheet-list').addEventListener('click', async (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-sheet-act]')
        if (!btn) return
        const act = btn.dataset.sheetAct!
        const b = state.bookmarks.find((x) => x.id === Number(btn.dataset.sheetId))
        closeActionSheet()
        if (!b) return
        if (act === 'copy') { await navigator.clipboard.writeText(btn.dataset.sheetVal || ''); toast('Short link copied!') }
        else if (act === 'edit') openEditModal(b)
        else if (act === 'pub') await togglePublic(b)
        else if (act === 'blog') await sendToBlog(b)
        else if (act === 'arch') await toggleArchive(b)
        else if (act === 'del') await deleteBookmark(b)
    })

    // Bookmark Modal
    el('#btn-close-bm').addEventListener('click', closeBookmarkModal)
    el('#btn-cancel-bm').addEventListener('click', closeBookmarkModal)
    el('#modal-bookmark').addEventListener('click', (e) => {
        if (e.target === e.currentTarget) closeBookmarkModal()
    })
    el('#btn-fetch-preview').addEventListener('click', () => { void fetchPreview() })
    el('#btn-ai-enrich').addEventListener('click', () => { void doAiEnrich() })
    el('#btn-toggle-public').addEventListener('click', () => {
        state.modalIsPublic = !state.modalIsPublic
        renderModalPublicBtn()
    })
    el('#btn-suggest-slug').addEventListener('click', () => {
        const slug = Math.random().toString(36).slice(2, 8)
        el<HTMLInputElement>('#m-slug').value = slug
        el('#slug-live').textContent = slug
        void checkSlugAvailability(slug)
    })
    el<HTMLInputElement>('#m-url').addEventListener('input', (e) => {
        const val = (e.target as HTMLInputElement).value.trim()
        if (previewTimer) clearTimeout(previewTimer)
        previewTimer = setTimeout(() => {
            void checkUrlDuplicate(val)
            void fetchPreview()
        }, 500)
    })
    el<HTMLInputElement>('#m-slug').addEventListener('input', (e) => {
        const slug = (e.target as HTMLInputElement).value.trim().toLowerCase()
        el('#slug-live').textContent = slug || '…'
        if (slugTimer) clearTimeout(slugTimer)
        slugTimer = setTimeout(() => { void checkSlugAvailability(slug) }, 280)
    })

    const addModalTag = () => {
        const inp = el<HTMLInputElement>('#m-tag-input')
        const parts = inp.value
            .split(/[\s,]+/)
            .map((t) => t.trim().toLowerCase().replace(/^#/, ''))
            .filter(Boolean)
        let added = false
        for (const raw of parts) {
            if (!state.modalTags.includes(raw)) {
                state.modalTags.push(raw)
                added = true
            }
        }
        if (added) renderModalTags()
        inp.value = ''
    }
    el('#btn-add-tag').addEventListener('click', addModalTag)
    el<HTMLInputElement>('#m-tag-input').addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ',' || e.key === ' ') {
            e.preventDefault()
            addModalTag()
        }
    })
    el<HTMLInputElement>('#m-tag-input').addEventListener('input', (e) => {
        const val = (e.target as HTMLInputElement).value
        if (/[\s,]$/.test(val)) addModalTag()
    })
    el('#m-tags-chips').addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-m-rem-tag]')
        if (!btn) return
        state.modalTags = state.modalTags.filter((t) => t !== btn.dataset.mRemTag)
        renderModalTags()
    })
    el('#m-ai-tags').addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-m-rem-ai-tag]')
        if (!btn) return
        state.modalAiTags = state.modalAiTags.filter((t) => t !== btn.dataset.mRemAiTag)
        renderModalAiBox()
    })

    el('#form-bookmark').addEventListener('submit', async (e) => {
        e.preventDefault()
        const errEl = el<HTMLElement>('#m-form-error')
        errEl.classList.add('hidden')

        const url = el<HTMLInputElement>('#m-url').value.trim()
        const slug = el<HTMLInputElement>('#m-slug').value.trim().toLowerCase()
        const title = el<HTMLInputElement>('#m-title').value.trim()
        const short_description = el<HTMLTextAreaElement>('#m-desc').value.trim()
        const expiresVal = el<HTMLInputElement>('#m-expires').value

        const payload: Record<string, unknown> = {
            url,
            slug,
            title: title || null,
            short_description: short_description || null,
            is_public: state.modalIsPublic,
            tag_list: state.modalTags,
            ai_summary: state.modalAiSummary,
            ai_tags: state.modalAiTags,
            expires_at: expiresVal ? `${expiresVal}T23:59:59Z` : null,
        }

        const btn = el<HTMLButtonElement>('#btn-submit-bm')
        btn.disabled = true
        try {
            const res = state.modalMode === 'edit' && state.editId
                ? await api('PATCH', `/api/bookmarks/${state.editId}`, payload)
                : await api('POST', '/api/bookmarks', payload)
            if (!res.ok) {
                errEl.textContent = await apiError(res)
                errEl.classList.remove('hidden')
                return
            }
            notifyOverlay('bookmark-saved', { slug })
            el('#modal-bookmark').classList.add('hidden')
            toast(state.modalMode === 'edit' ? 'Bookmark updated' : 'Bookmark saved!')
            if (state.bookmarkletMode || state.popupMode) {
                setTimeout(() => window.close(), 350)
                return
            }
            await Promise.all([loadBookmarks(state.meta.page), loadTags()])
        } finally {
            btn.disabled = false
        }
    })

    // Full-Text modal
    el('#btn-close-ft').addEventListener('click', () => el('#modal-fulltext').classList.add('hidden'))
    el('#modal-fulltext').addEventListener('click', (e) => {
        if (e.target === e.currentTarget) el('#modal-fulltext').classList.add('hidden')
    })

    // Share Tag modal
    el('#btn-close-share-tag').addEventListener('click', () => el('#modal-share-tag').classList.add('hidden'))
    el('#share-tag-body').addEventListener('click', async (e) => {
        const t = e.target as HTMLElement
        const copy = t.closest<HTMLButtonElement>('[data-copy-share-url]')
        if (copy) {
            await navigator.clipboard.writeText(copy.dataset.copyShareUrl!)
            toast('Share link copied!')
            return
        }
        const enable = t.closest<HTMLButtonElement>('[data-enable-share]')
        if (enable) {
            const tag = enable.dataset.enableShare!
            const res = await api('POST', '/api/bookmarks/share-tag', { tag })
            if (res.ok) {
                const data = (await res.json()) as { url?: string }
                renderShareTagBody(tag, true, data.url || null)
            }
            return
        }
        const disable = t.closest<HTMLButtonElement>('[data-disable-share]')
        if (disable) {
            const tag = disable.dataset.disableShare!
            const res = await api('DELETE', `/api/bookmarks/share-tag/${encodeURIComponent(tag)}`)
            if (res.ok) renderShareTagBody(tag, false, null)
        }
    })

    // Rename Tag modal
    el('#btn-cancel-rename-tag').addEventListener('click', () => el('#modal-rename-tag').classList.add('hidden'))
    el<HTMLInputElement>('#rename-tag-input').addEventListener('input', (e) => {
        const val = (e.target as HTMLInputElement).value.trim().toLowerCase()
        const warn = el<HTMLElement>('#rename-tag-warn')
        if (val && val !== state.activeTag && state.tags.some((t) => t.tag === val)) {
            warn.textContent = `#${val} already exists — bookmarks will be merged into #${val}.`
            warn.classList.remove('hidden')
        } else {
            warn.classList.add('hidden')
        }
    })
    el('#form-rename-tag').addEventListener('submit', async (e) => {
        e.preventDefault()
        if (!state.activeTag) return
        const to = el<HTMLInputElement>('#rename-tag-input').value.trim().toLowerCase()
        if (!to || to === state.activeTag) return
        const res = await api('POST', '/api/bookmarks/tags/rename', { from: state.activeTag, to })
        if (!res.ok) {
            el('#rename-tag-error').textContent = await apiError(res)
            el('#rename-tag-error').classList.remove('hidden')
            return
        }
        state.activeTag = to
        el('#modal-rename-tag').classList.add('hidden')
        toast(`Tag renamed to #${to}`)
        await Promise.all([loadTags(), loadBookmarks(1)])
    })
}

// ── Boot ──────────────────────────────────────────────────────────────────────

async function boot(): Promise<void> {
    initSuiteMenu('dashboard')

    const params = new URLSearchParams(location.search)
    const preUrl = params.get('url') || ''
    const preTitle = params.get('title') || ''
    const preDesc = params.get('desc') || ''
    const preText = params.get('text') || ''
    const editId = params.get('editId') ? Number.parseInt(params.get('editId')!, 10) : null
    state.overlaySource = params.get('source') || null
    state.popupMode = params.get('popup') === '1'

    const meRes = await api('GET', '/api/auth/me')
    if (!meRes.ok) {
        if (preUrl || editId || location.pathname === '/add') {
            location.replace('/login?next=' + encodeURIComponent(location.pathname + location.search))
        } else {
            location.replace('/landing')
        }
        return
    }

    const user = (await meRes.json()) as CurrentUser
    state.user = user
    applyUserToHeader(user)

    el<HTMLAnchorElement>('#bookmarklet-link').href = buildBookmarkletHref()
    bindEvents()
    applySidebarLayout()

    el('#loading').classList.add('hidden')
    el('#workspace').classList.remove('hidden')

    await Promise.all([loadBookmarks(1), loadTags()])

    if (editId && Number.isFinite(editId) && editId > 0) {
        const res = await api('GET', `/api/bookmarks/${editId}`)
        if (res.ok) {
            const { data } = (await res.json()) as { data?: Bookmark }
            if (data) openEditModal(data)
        } else {
            toast('Could not load bookmark', 'error')
        }
    } else if (preUrl) {
        state.bookmarkletMode = true
        openAddModal({ url: preUrl, title: preTitle, desc: preDesc, text: preText })
    } else if (location.pathname === '/add') {
        openAddModal()
    }
}

void boot()
