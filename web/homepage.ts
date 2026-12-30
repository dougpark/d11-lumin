import { escHtml, qs } from './lib/dom.ts'
import { applyUserToHeader, initSuiteMenu, type CurrentUser } from './lib/session.ts'

// ── Types ─────────────────────────────────────────────────────────────────────

type HomepageBookmark = {
    id: number
    url: string
    title?: string | null
    short_description?: string | null
    favicon_url?: string | null
    is_public?: number
    tag_list?: string[]
    ai_summary?: string | null
    ai_tags?: string[]
    created_at?: string
}

// ── State ─────────────────────────────────────────────────────────────────────

const state = {
    user: null as CurrentUser | null,
    bookmarkId: '',
    bookmarks: [] as HomepageBookmark[],
    query: '',
}

let overlayRefreshTimer: ReturnType<typeof setTimeout> | null = null

const el = <T extends HTMLElement>(sel: string) => qs(sel) as T

function getBookmarkIdFromPath(): string {
    const parts = location.pathname.replace(/\/+$/, '').split('/').filter(Boolean)
    if (parts.length >= 2 && (parts[0] === 'h' || parts[0] === 'm')) {
        return decodeURIComponent(parts[1]!)
    }
    return new URLSearchParams(location.search).get('tag')?.trim() || ''
}

function storageKey(): string {
    return `lumin_hp_groups_${state.bookmarkId.toLowerCase()}`
}

function readOpenGroups(): Record<string, boolean> {
    try {
        const raw = localStorage.getItem(storageKey())
        return raw ? (JSON.parse(raw) as Record<string, boolean>) : {}
    } catch {
        return {}
    }
}

function writeOpenGroups(map: Record<string, boolean>): void {
    try {
        localStorage.setItem(storageKey(), JSON.stringify(map))
    } catch {
        // ignore storage quota errors
    }
}

function normalizeTag(tag: string): string {
    return String(tag || '').split(':')[0]!.trim()
}

function filterBookmarks(list: HomepageBookmark[], q: string): HomepageBookmark[] {
    const clean = q.trim().toLowerCase()
    if (!clean) return list
    const terms = clean.split(/\s+/).filter(Boolean)
    return list.filter((b) => {
        const haystack = [
            b.title || '',
            b.url || '',
            b.short_description || '',
            b.ai_summary || '',
            ...(Array.isArray(b.tag_list) ? b.tag_list : []),
            ...(Array.isArray(b.ai_tags) ? b.ai_tags : []),
        ].join(' ').toLowerCase()
        return terms.every((t) => haystack.includes(t))
    })
}

function splitBookmarks(list: HomepageBookmark[]): { standalone: HomepageBookmark[]; groups: Array<[string, HomepageBookmark[]]> } {
    const base = state.bookmarkId.toLowerCase()
    const standalone: HomepageBookmark[] = []
    const map = new Map<string, HomepageBookmark[]>()

    for (const b of list) {
        const tags = (Array.isArray(b.tag_list) ? b.tag_list : [])
            .map(normalizeTag)
            .filter((t) => t && t.toLowerCase() !== base)
        if (!tags.length) {
            standalone.push(b)
            continue
        }
        for (const tag of tags) {
            const arr = map.get(tag) || []
            arr.push(b)
            map.set(tag, arr)
        }
    }

    const groups = Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]))
    return { standalone, groups }
}

// ── Rendering ─────────────────────────────────────────────────────────────────

function renderBookmarkRow(b: HomepageBookmark): string {
    const title = b.title || b.url || 'Untitled'
    const summary = b.ai_summary || b.short_description || ''
    const tags = Array.isArray(b.tag_list) ? b.tag_list : []
    const isPrivate = b.is_public === 0
    const canEdit = Boolean(state.user)

    const favicon = b.favicon_url
        ? `<img src="${escHtml(b.favicon_url)}" alt="" class="w-4 h-4 rounded-[3px] object-contain flex-shrink-0" loading="lazy" onerror="this.style.display='none'">`
        : '<span class="w-2 h-2 rounded-full bg-g-blue/70 flex-shrink-0"></span>'

    const lockBadge = isPrivate
        ? '<span class="text-[10px] text-g-gray flex-shrink-0" title="Private bookmark">🔒</span>'
        : ''

    return `
        <div class="px-4 py-2.5 hover:bg-blue-50/40 transition-colors">
            <div class="flex items-center gap-2.5 min-w-0">
                ${favicon}
                <a href="${escHtml(b.url)}" target="_blank" rel="noopener noreferrer" title="${escHtml(b.url)}"
                    class="flex-1 min-w-0 text-sm font-medium text-g-black hover:text-g-blue truncate py-0.5">
                    ${escHtml(title)}
                </a>
                ${lockBadge}
                <button type="button" data-toggle-info="${b.id}" aria-label="Show details" title="Details"
                    class="flex-shrink-0 w-7 h-7 rounded-full inline-flex items-center justify-center text-g-gray/70 hover:text-g-blue hover:bg-blue-50 transition-colors text-xs font-semibold">
                    i
                </button>
                ${canEdit ? `<button type="button" data-edit-id="${b.id}" aria-label="Edit bookmark" title="Edit"
                    class="flex-shrink-0 w-7 h-7 rounded-full inline-flex items-center justify-center text-g-gray/70 hover:text-g-blue hover:bg-blue-50 transition-colors">
                    <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                            d="M15.232 5.232l3.536 3.536M9 13l6.586-6.586a2 2 0 112.828 2.828L11.828 15.828a2 2 0 01-1.414.586H8v-2.414a2 2 0 01.586-1.414z" />
                    </svg>
                </button>` : ''}
            </div>
            <div data-info-panel="${b.id}" class="hidden mt-2 pl-6.5 pr-1 pb-1 space-y-1.5 text-xs text-g-gray">
                <a href="${escHtml(b.url)}" target="_blank" rel="noopener noreferrer"
                    class="block text-[11px] font-mono text-g-blue hover:underline break-all">${escHtml(b.url)}</a>
                ${summary ? `<p class="leading-relaxed">${escHtml(summary)}</p>` : ''}
                ${tags.length ? `<div class="flex flex-wrap gap-1">${tags.map((t) => `<span class="text-[10px] bg-[#F3F4F6] text-g-gray px-2 py-0.5 rounded-full">#${escHtml(t)}</span>`).join('')}</div>` : ''}
            </div>
        </div>`
}

function updateToggleAllLabel(): void {
    const groups = Array.from(document.querySelectorAll<HTMLDetailsElement>('details.hp-group'))
    const btn = el<HTMLButtonElement>('#btn-toggle-all')
    if (!groups.length) {
        btn.classList.add('hidden')
        return
    }
    btn.classList.remove('hidden')
    const allOpen = groups.every((g) => g.open)
    btn.textContent = allOpen ? 'Collapse All' : 'Expand All'
}

function render(): void {
    const filtered = filterBookmarks(state.bookmarks, state.query)
    const standaloneEl = el<HTMLElement>('#standalone-section')
    const groupsEl = el<HTMLElement>('#groups-section')

    if (!filtered.length) {
        el('#content').classList.add('hidden')
        el('#empty-title').textContent = state.query ? `No links matching “${state.query}”` : 'No bookmarks found'
        el('#empty-sub').textContent = state.query ? 'Try a different search term.' : `Tag bookmarks with #${state.bookmarkId} to show them here.`
        el('#empty').classList.remove('hidden')
        el('#btn-toggle-all').classList.add('hidden')
        return
    }

    el('#empty').classList.add('hidden')
    el('#content').classList.remove('hidden')

    const { standalone, groups } = splitBookmarks(filtered)
    const openMap = readOpenGroups()
    const forceOpen = Boolean(state.query.trim())

    if (standalone.length) {
        standaloneEl.innerHTML = standalone.map(renderBookmarkRow).join('')
        standaloneEl.classList.remove('hidden')
    } else {
        standaloneEl.innerHTML = ''
        standaloneEl.classList.add('hidden')
    }

    groupsEl.innerHTML = groups.map(([name, items]) => {
        const isOpen = forceOpen || openMap[name] !== false
        return `
            <details class="hp-group bg-white border border-g-border rounded-[16px] shadow-xs overflow-hidden"
                data-group-name="${escHtml(name)}" ${isOpen ? 'open' : ''}>
                <summary class="px-4 py-3 bg-[#FAFAFA] border-b border-g-border/70 flex items-center justify-between gap-2 cursor-pointer select-none hover:bg-blue-50/40 transition-colors">
                    <span class="flex items-center gap-2 min-w-0">
                        <svg class="hp-chevron w-3.5 h-3.5 text-g-gray transition-transform duration-150 flex-shrink-0"
                            fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M9 5l7 7-7 7" />
                        </svg>
                        <span class="text-sm font-semibold text-g-black truncate">${escHtml(name)}</span>
                    </span>
                    <span class="text-xs font-medium text-g-gray bg-white border border-g-border px-2 py-0.5 rounded-full tabular-nums flex-shrink-0">${items.length}</span>
                </summary>
                <div class="divide-y divide-g-border/60">${items.map(renderBookmarkRow).join('')}</div>
            </details>`
    }).join('')

    updateToggleAllLabel()
}

// ── Data Loading & Overlay Refresh ────────────────────────────────────────────

async function loadBookmarks(): Promise<void> {
    const res = await fetch(`/api/homepage/${encodeURIComponent(state.bookmarkId)}`)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const payload = (await res.json()) as { bookmarks?: HomepageBookmark[] }
    state.bookmarks = Array.isArray(payload.bookmarks) ? payload.bookmarks : []
}

function scheduleOverlayRefresh(): void {
    if (overlayRefreshTimer) clearTimeout(overlayRefreshTimer)
    overlayRefreshTimer = setTimeout(async () => {
        overlayRefreshTimer = null
        try {
            await loadBookmarks()
            render()
        } catch {
            // keep existing UI
        }
    }, 150)
}

function openEditOverlay(bookmarkId: number): void {
    const url = `/add?editId=${encodeURIComponent(String(bookmarkId))}&source=homepage&popup=1`
    window.open(url, 'lumin-edit-bookmark', 'width=560,height=720,resizable=yes,scrollbars=yes')
}

// ── Event Wiring ──────────────────────────────────────────────────────────────

function syncSearch(val: string): void {
    state.query = val
    const d = el<HTMLInputElement>('#search-desktop')
    const m = el<HTMLInputElement>('#search-mobile')
    if (d.value !== val) d.value = val
    if (m.value !== val) m.value = val
    render()
}

function bindEvents(): void {
    el<HTMLInputElement>('#search-desktop').addEventListener('input', (e) => syncSearch((e.target as HTMLInputElement).value))
    el<HTMLInputElement>('#search-mobile').addEventListener('input', (e) => syncSearch((e.target as HTMLInputElement).value))

    el('#btn-toggle-all').addEventListener('click', () => {
        const groups = Array.from(document.querySelectorAll<HTMLDetailsElement>('details.hp-group'))
        const openAll = !groups.every((g) => g.open)
        const map = readOpenGroups()
        for (const g of groups) {
            g.open = openAll
            if (g.dataset.groupName) map[g.dataset.groupName] = openAll
        }
        writeOpenGroups(map)
        updateToggleAllLabel()
    })

    el('#groups-section').addEventListener('toggle', (e) => {
        const details = e.target as HTMLDetailsElement
        if (!details.matches('details.hp-group') || state.query.trim()) return
        const map = readOpenGroups()
        if (details.dataset.groupName) map[details.dataset.groupName] = details.open
        writeOpenGroups(map)
        updateToggleAllLabel()
    }, true)

    el('#content').addEventListener('click', (e) => {
        const t = e.target as HTMLElement
        const infoBtn = t.closest<HTMLButtonElement>('[data-toggle-info]')
        if (infoBtn) {
            const id = infoBtn.dataset.toggleInfo!
            document.querySelectorAll(`[data-info-panel="${id}"]`).forEach((p) => p.classList.toggle('hidden'))
            return
        }
        const editBtn = t.closest<HTMLButtonElement>('[data-edit-id]')
        if (editBtn) {
            openEditOverlay(Number(editBtn.dataset.editId))
        }
    })

    window.addEventListener('message', (event) => {
        if (event.origin !== location.origin) return
        const data = event.data as { source?: string; overlaySource?: string; type?: string } | null
        if (data?.source !== 'lumin-app-overlay' || data.overlaySource !== 'homepage') return
        if (data.type === 'bookmark-saved' || data.type === 'bookmark-updated' || data.type === 'modal-closed') {
            scheduleOverlayRefresh()
        }
    })
}

// ── Boot ──────────────────────────────────────────────────────────────────────

async function boot(): Promise<void> {
    initSuiteMenu('homepage')
    state.bookmarkId = getBookmarkIdFromPath()

    if (state.bookmarkId) {
        const label = state.bookmarkId.charAt(0).toUpperCase() + state.bookmarkId.slice(1)
        document.title = `${label} — Lumin`
        el('#hp-heading').textContent = `#${state.bookmarkId}`
    }

    // Optional auth check (homepage works for both signed-in owners and public visitors)
    try {
        const res = await fetch('/api/auth/me')
        if (res.ok) {
            const user = (await res.json()) as CurrentUser
            state.user = user
            applyUserToHeader(user)
        }
    } catch {
        // public visitor
    }

    bindEvents()

    if (!state.bookmarkId) {
        el('#loading').classList.add('hidden')
        el('#empty-title').textContent = 'Missing homepage tag'
        el('#empty').classList.remove('hidden')
        return
    }

    try {
        await loadBookmarks()
        el('#loading').classList.add('hidden')
        render()
    } catch {
        el('#loading').classList.add('hidden')
        el('#empty-title').textContent = 'Could not load bookmarks'
        el('#empty').classList.remove('hidden')
    }
}

void boot()
