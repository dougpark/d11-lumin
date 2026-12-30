import { api } from './lib/api.ts'
import { escHtml, qs } from './lib/dom.ts'
import { applyUserToHeader, initSuiteMenu, type CurrentUser } from './lib/session.ts'

// ── Types ─────────────────────────────────────────────────────────────────────

type ExploreBookmark = {
    id: number
    url: string
    title?: string | null
    short_description?: string | null
    favicon_url?: string | null
    hit_count: number
    tag_list?: string | string[]
    ai_tags?: string | string[] | null
    ai_summary?: string | null
    created_at?: string | null
}

type ExploreGroup = {
    name: string
    bookmarks: ExploreBookmark[]
}

// ── Icons ─────────────────────────────────────────────────────────────────────

const CLIP_SVG = `<svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4m-2-2h4"/></svg>`
const CHECK_SVG = `<svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7"/></svg>`
const X_SVG = `<svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>`
const SPIN_SVG = `<svg class="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"></path></svg>`

// ── Route & State ─────────────────────────────────────────────────────────────

const isHExplore = location.pathname === '/he' || location.pathname.startsWith('/he/')
const basePrefix = isHExplore ? '/he' : '/e'
const brandLabel = isHExplore ? 'HExplore' : 'Explore'

function tagFromPath(): string {
    const path = location.pathname.replace(/\/+$/, '')
    if (path === '/e' || path === '/he' || path === '/explore') return ''
    const parts = path.split('/').filter(Boolean)
    if (parts.length >= 2 && (parts[0] === 'e' || parts[0] === 'he')) {
        return decodeURIComponent(parts[1]!)
    }
    return ''
}

const state = {
    signedIn: false,
    currentTag: tagFromPath(),
    currentMode: (new URLSearchParams(location.search).has('community') ? 'community' : 'personal') as 'personal' | 'community',
    bookmarksById: new Map<number, ExploreBookmark>(),
}

const el = <T extends HTMLElement>(sel: string) => qs(sel) as T

function decodeHtml(s: unknown): string {
    const ta = document.createElement('textarea')
    ta.innerHTML = String(s ?? '')
    return ta.value
}

function safeHtml(s: unknown): string {
    return escHtml(decodeHtml(s))
}

function parseTags(raw: string | string[] | null | undefined): string[] {
    if (Array.isArray(raw)) return raw.filter((x): x is string => typeof x === 'string')
    if (typeof raw !== 'string') return []
    try {
        const v = JSON.parse(raw)
        return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
    } catch {
        return []
    }
}

function setSearchValues(val: string): void {
    el<HTMLInputElement>('#search-desktop').value = val
    el<HTMLInputElement>('#search-mobile').value = val
}

function syncUrl(push = false): void {
    const base = state.currentTag ? `${basePrefix}/${encodeURIComponent(state.currentTag)}` : basePrefix
    const url = base + (state.currentMode === 'community' ? '?community' : '')
    const historyState = { tag: state.currentTag, mode: state.currentMode }
    if (push) history.pushState(historyState, '', url)
    else history.replaceState(historyState, '', url)
}

function applyHeaderMeta(): void {
    const isCommunity = state.currentMode === 'community'
    const isLanding = !state.currentTag

    if (isLanding) {
        document.title = `${brandLabel}${isCommunity ? ' · Community' : ''} — Lumin`
        el('#page-title').textContent = brandLabel
    } else {
        const display = state.currentTag.charAt(0).toUpperCase() + state.currentTag.slice(1)
        document.title = `${display} · ${isCommunity ? 'Community' : 'Personal'} — Lumin`
        el('#page-title').textContent = display
    }

    el('#btn-top-tags').classList.toggle('hidden', isLanding)
    el('#empty-tag').textContent = `#${state.currentTag || 'explore'}`

    const ph = isLanding ? 'Filter tags…' : `Filter in #${state.currentTag}…`
    el<HTMLInputElement>('#search-desktop').placeholder = ph
    el<HTMLInputElement>('#search-mobile').placeholder = ph

    const active = 'px-2.5 sm:px-3 py-1 rounded-full font-semibold bg-white text-g-blue shadow-xs transition-colors'
    const inactive = 'px-2.5 sm:px-3 py-1 rounded-full font-medium text-g-gray hover:text-g-black transition-colors'
    el('#btn-mine').className = isCommunity ? inactive : active
    el('#btn-all').className = isCommunity ? active : inactive
}

// ── Favicon & Detail Modal ────────────────────────────────────────────────────

function faviconHtml(b: ExploreBookmark, sizeCls = 'w-4 h-4'): string {
    const letter = ((b.title || b.url || '?')[0] || '?').toUpperCase()
    if (b.favicon_url) {
        return `<img src="${escHtml(b.favicon_url)}" alt="" loading="lazy" class="${sizeCls} rounded object-contain flex-shrink-0" onerror="this.style.display='none'">`
    }
    return `<span class="${sizeCls} bg-blue-100 text-g-blue rounded text-[9px] font-bold inline-flex items-center justify-center flex-shrink-0">${escHtml(letter)}</span>`
}

function openDetail(id: number): void {
    const b = state.bookmarksById.get(id)
    if (!b) return

    el('#d-favicon').innerHTML = faviconHtml(b, 'w-8 h-8 rounded-[8px]')
    el('#d-title').textContent = decodeHtml(b.title || b.url)
    const urlEl = el<HTMLAnchorElement>('#d-url')
    urlEl.href = b.url
    urlEl.textContent = b.url

    const descEl = el('#d-desc')
    if (b.short_description) {
        descEl.textContent = decodeHtml(b.short_description)
        descEl.classList.remove('hidden')
    } else {
        descEl.classList.add('hidden')
    }

    const aiWrap = el('#d-ai-wrap')
    if (b.ai_summary) {
        el('#d-ai-summary').textContent = decodeHtml(b.ai_summary)
        aiWrap.classList.remove('hidden')
    } else {
        aiWrap.classList.add('hidden')
    }

    const tags = parseTags(b.tag_list)
    const aiTags = parseTags(b.ai_tags)
    const tagsWrap = el('#d-tags-wrap')
    if (tags.length || aiTags.length) {
        tagsWrap.innerHTML = [
            ...tags.map((t) => `<span class="bg-[#F3F4F6] text-g-gray text-xs px-2 py-0.5 rounded-full">#${safeHtml(t)}</span>`),
            ...aiTags.map((t) => `<span class="bg-purple-50 text-purple-700 text-xs px-2 py-0.5 rounded-full border border-purple-100">✦ ${safeHtml(t)}</span>`),
        ].join('')
        tagsWrap.classList.remove('hidden')
    } else {
        tagsWrap.classList.add('hidden')
    }

    el('#d-saved').textContent = b.created_at
        ? `Saved ${new Date(b.created_at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}`
        : ''
    el('#d-hits').textContent = b.hit_count > 0 ? `${b.hit_count} click${b.hit_count === 1 ? '' : 's'}` : 'Never opened'
    el<HTMLAnchorElement>('#d-open-btn').href = b.url

    const bd = el('#detail-backdrop')
    bd.classList.remove('hidden')
    bd.classList.add('flex')
    document.body.style.overflow = 'hidden'
}

function closeDetail(): void {
    const bd = el('#detail-backdrop')
    bd.classList.add('hidden')
    bd.classList.remove('flex')
    document.body.style.overflow = ''
}

// ── Clip to Mine ──────────────────────────────────────────────────────────────

function makeSlug(url: string, suffix = ''): string {
    try {
        const u = new URL(url)
        const base = (u.hostname + u.pathname)
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 56)
        return (base || 'clip') + (suffix ? `-${suffix}` : '')
    } catch {
        return `clip${suffix ? `-${suffix}` : ''}`
    }
}

function setClipped(btn: HTMLButtonElement): void {
    btn.innerHTML = CHECK_SVG
    btn.title = 'Already in Mine'
    btn.className = btn.className.replace('text-g-gray', 'text-green-500').replace('opacity-40', 'opacity-100')
    btn.dataset.clipped = '1'
}

async function clipBookmark(btn: HTMLButtonElement): Promise<void> {
    if (btn.dataset.clipping || btn.dataset.clipped) return
    btn.dataset.clipping = '1'
    btn.innerHTML = SPIN_SVG

    const url = btn.dataset.url || ''
    const title = btn.dataset.title || ''
    const favicon_url = btn.dataset.favicon || ''
    const body = {
        url,
        title: title || undefined,
        favicon_url: favicon_url || undefined,
        tag_list: state.currentTag ? [state.currentTag] : [],
        is_public: false,
        slug: makeSlug(url),
    }

    let res = await api('POST', '/api/bookmarks', body)
    if (res.status === 409) {
        const chk = await api('GET', `/api/bookmarks/check-url?url=${encodeURIComponent(url)}`)
            .then((r) => r.json() as Promise<{ exists?: boolean }>)
            .catch(() => ({ exists: false }))
        if (chk.exists) {
            delete btn.dataset.clipping
            setClipped(btn)
            return
        }
        res = await api('POST', '/api/bookmarks', {
            ...body,
            slug: makeSlug(url, Math.random().toString(36).slice(2, 6)),
        })
    }

    delete btn.dataset.clipping
    if (res.ok) {
        setClipped(btn)
    } else {
        btn.innerHTML = X_SVG
        btn.title = res.status === 401 ? 'Sign in to clip' : 'Clip failed'
        btn.className = btn.className.replace('text-g-gray', 'text-red-400')
        setTimeout(() => {
            btn.innerHTML = CLIP_SVG
            btn.className = btn.className.replace('text-red-400', 'text-g-gray')
            btn.title = 'Clip to mine'
        }, 2500)
    }
}

async function markAlreadyClipped(): Promise<void> {
    if (!state.signedIn) return
    const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('.clip-btn'))
    if (!buttons.length) return
    await Promise.all(buttons.map(async (btn) => {
        try {
            const res = await api('GET', `/api/bookmarks/check-url?url=${encodeURIComponent(btn.dataset.url || '')}`)
            if (!res.ok) return
            const { exists } = (await res.json()) as { exists?: boolean }
            if (exists) setClipped(btn)
        } catch {
            // ignore
        }
    }))
}

// ── Rendering & Data Loading ──────────────────────────────────────────────────

function renderCard(group: ExploreGroup): string {
    const links = group.bookmarks.map((b) => {
        state.bookmarksById.set(b.id, b)
        const clipBtn = state.currentMode === 'community'
            ? `<button type="button" class="clip-btn flex-shrink-0 p-1 opacity-40 group-hover:opacity-100 text-g-gray hover:text-g-blue transition-all rounded"
                    data-url="${escHtml(b.url)}" data-title="${safeHtml(b.title || '')}" data-favicon="${escHtml(b.favicon_url || '')}"
                    title="Clip to mine">${CLIP_SVG}</button>`
            : ''
        return `
            <div class="link-row flex items-center gap-1.5 px-2 py-1.5 -mx-2 rounded-[8px] hover:bg-blue-50/70 group transition-colors">
                <button type="button" data-open-detail="${b.id}" title="View details"
                    class="flex-shrink-0 p-0.5 -m-0.5 hover:scale-110 transition-transform rounded">
                    ${faviconHtml(b)}
                </button>
                <a href="${escHtml(b.url)}" target="_blank" rel="noopener noreferrer"
                    class="flex-1 text-sm text-g-black group-hover:text-g-blue transition-colors leading-snug truncate min-w-0">
                    ${safeHtml(b.title || b.url)}
                </a>
                ${b.hit_count > 0 ? `<span class="text-[11px] text-g-gray flex-shrink-0 tabular-nums ml-1">${b.hit_count}</span>` : ''}
                ${clipBtn}
            </div>`
    }).join('')

    return `
        <div class="bg-white border border-g-border rounded-[18px] p-5 card-glow">
            <button type="button" data-tag="${safeHtml(group.name.toLowerCase())}"
                class="tag-nav-btn text-[11px] font-semibold text-g-gray uppercase tracking-widest mb-3 leading-none hover:text-g-blue transition-colors text-left w-full">
                #${safeHtml(group.name)}
            </button>
            <div class="space-y-0.5">${links}</div>
        </div>`
}

async function loadView(): Promise<void> {
    applyHeaderMeta()
    el('#grid').classList.add('hidden')
    el('#empty').classList.add('hidden')
    el('#loading').classList.remove('hidden')
    state.bookmarksById.clear()

    const q = state.currentMode === 'community' ? '?community' : ''

    try {
        if (!state.currentTag) {
            const res = await fetch(`/api/e${q}`)
            el('#loading').classList.add('hidden')
            if (!res.ok) { el('#empty').classList.remove('hidden'); return }
            const { tags = [] } = (await res.json()) as { tags?: Array<{ tag: string; count: number }> }
            if (!tags.length) { el('#empty').classList.remove('hidden'); return }

            const grid = el('#card-grid')
            grid.className = 'flex flex-wrap gap-2'
            grid.removeAttribute('style')
            grid.innerHTML = tags.map(({ tag, count }) => `
                <button type="button" data-tag="${safeHtml(tag)}"
                    class="tag-nav-btn inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border border-g-border bg-white hover:border-g-blue hover:text-g-blue text-sm font-medium text-g-gray transition-colors">
                    <span class="font-mono text-xs">#${safeHtml(tag)}</span>
                    <span class="text-xs opacity-60 tabular-nums">${count}</span>
                </button>`).join('')
            setSearchValues('')
            el('#grid').classList.remove('hidden')
            return
        }

        const res = await fetch(`/api/e/${encodeURIComponent(state.currentTag)}${q}`)
        el('#loading').classList.add('hidden')
        if (!res.ok) { el('#empty').classList.remove('hidden'); return }
        const { groups = [] } = (await res.json()) as { groups?: ExploreGroup[] }
        if (!groups.length) { el('#empty').classList.remove('hidden'); return }

        const grid = el('#card-grid')
        grid.className = 'grid gap-4'
        grid.style.gridTemplateColumns = 'repeat(auto-fill, minmax(260px, 1fr))'
        grid.innerHTML = groups.map(renderCard).join('')
        setSearchValues('')
        el('#grid').classList.remove('hidden')
        if (state.currentMode === 'community') void markAlreadyClipped()
    } catch {
        el('#loading').classList.add('hidden')
        el('#empty').classList.remove('hidden')
    }
}

function filterCards(query: string): void {
    setSearchValues(query)
    const q = query.trim().toLowerCase()
    if (!state.currentTag) {
        document.querySelectorAll<HTMLElement>('#card-grid .tag-nav-btn').forEach((pill) => {
            pill.style.display = !q || (pill.dataset.tag || '').toLowerCase().includes(q) ? '' : 'none'
        })
        return
    }
    const terms = q.split(/\s+/).filter(Boolean)
    document.querySelectorAll<HTMLElement>('#card-grid > div').forEach((card) => {
        const groupName = (card.querySelector<HTMLElement>('.tag-nav-btn')?.dataset.tag || '').toLowerCase()
        let anyVisible = false
        card.querySelectorAll<HTMLElement>('.link-row').forEach((row) => {
            const text = (row.textContent || '').toLowerCase() + ' ' + groupName
            const match = !terms.length || terms.every((t) => text.includes(t))
            row.style.display = match ? '' : 'none'
            if (match) anyVisible = true
        })
        card.style.display = anyVisible ? '' : 'none'
    })
}

// ── Event Wiring & Boot ───────────────────────────────────────────────────────

function bindEvents(): void {
    el('#btn-mine').addEventListener('click', () => {
        if (state.currentMode === 'personal') return
        state.currentMode = 'personal'
        syncUrl(false)
        void loadView()
    })
    el('#btn-all').addEventListener('click', () => {
        if (state.currentMode === 'community') return
        state.currentMode = 'community'
        syncUrl(false)
        void loadView()
    })
    el('#btn-top-tags').addEventListener('click', () => {
        if (!state.currentTag) return
        state.currentTag = ''
        syncUrl(true)
        void loadView()
    })

    el('#btn-mobile-search').addEventListener('click', () => {
        const bar = el('#mobile-search-bar')
        const opened = bar.classList.toggle('hidden') === false
        if (opened) el<HTMLInputElement>('#search-mobile').focus()
    })
    el<HTMLInputElement>('#search-desktop').addEventListener('input', (e) => filterCards((e.target as HTMLInputElement).value))
    el<HTMLInputElement>('#search-mobile').addEventListener('input', (e) => filterCards((e.target as HTMLInputElement).value))

    el('#card-grid').addEventListener('click', (e) => {
        const t = e.target as HTMLElement
        const tagBtn = t.closest<HTMLButtonElement>('.tag-nav-btn')
        if (tagBtn?.dataset.tag) {
            state.currentTag = tagBtn.dataset.tag
            syncUrl(true)
            void loadView()
            return
        }
        const detailBtn = t.closest<HTMLButtonElement>('[data-open-detail]')
        if (detailBtn) {
            openDetail(Number(detailBtn.dataset.openDetail))
            return
        }
        const clipBtn = t.closest<HTMLButtonElement>('.clip-btn')
        if (clipBtn) {
            e.preventDefault()
            void clipBookmark(clipBtn)
        }
    })

    el('#btn-close-detail').addEventListener('click', closeDetail)
    el('#detail-backdrop').addEventListener('click', (e) => {
        if (e.target === e.currentTarget) closeDetail()
    })
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') closeDetail()
    })

    window.addEventListener('popstate', (e) => {
        const st = e.state as { tag?: string; mode?: 'personal' | 'community' } | null
        state.currentTag = st ? (st.tag ?? '') : tagFromPath()
        state.currentMode = st?.mode || (new URLSearchParams(location.search).has('community') ? 'community' : 'personal')
        void loadView()
    })
}

async function boot(): Promise<void> {
    initSuiteMenu('explore')

    try {
        const res = await fetch('/api/auth/me')
        if (res.ok) {
            const user = (await res.json()) as CurrentUser
            state.signedIn = true
            applyUserToHeader(user)
        }
    } catch {
        // guest mode
    }

    bindEvents()
    syncUrl(false)
    await loadView()
}

void boot()
