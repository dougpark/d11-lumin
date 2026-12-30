import { api } from './lib/api.ts'
import { escHtml, qs } from './lib/dom.ts'
import { applyUserToHeader, initSuiteMenu, type CurrentUser } from './lib/session.ts'

// ── Types ─────────────────────────────────────────────────────────────────────

type RssItem = {
    id?: number
    url: string
    title?: string | null
    summary?: string | null
    ai_summary?: string | null
    tag_list?: string | null
    ai_tags?: string | null
    feed_name?: string | null
    published_at?: string | null
}

type RssSource = { id: number | string; name: string; count: number }
type TopicGroup = { name: string; items: RssItem[] }

// ── Icons ─────────────────────────────────────────────────────────────────────

const CLIP_SVG = `<svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4m-2-2h4"/></svg>`
const CHECK_SVG = `<svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7"/></svg>`
const X_SVG = `<svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>`
const SPIN_SVG = `<svg class="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"></path></svg>`

// ── State ─────────────────────────────────────────────────────────────────────

function tagFromPath(): string {
    const path = location.pathname.replace(/\/+$/, '')
    if (path === '/n' || path === '/news') return ''
    const parts = path.split('/')
    const last = parts[parts.length - 1] || ''
    return last === 'n' || last === 'news' ? '' : decodeURIComponent(last)
}

const initialTag = tagFromPath()

const state = {
    signedIn: false,
    currentTag: initialTag,
    currentView: (initialTag ? 'topics' : 'feed') as 'feed' | 'topics',
    currentSource: initialTag ? '' : (new URLSearchParams(location.search).get('source') || ''),
    sourcesCache: null as { sources: RssSource[]; total: number } | null,
    feedItems: [] as RssItem[],
}

let searchTimer: ReturnType<typeof setTimeout> | null = null

// ── Helpers ───────────────────────────────────────────────────────────────────

const el = <T extends HTMLElement>(sel: string) => qs(sel) as T

function decodeHtml(s: unknown): string {
    const ta = document.createElement('textarea')
    ta.innerHTML = String(s ?? '')
    return ta.value
}

function safeHtml(s: unknown): string {
    return escHtml(decodeHtml(s))
}

function parseJsonArr(raw: string | null | undefined): string[] {
    try {
        const v = JSON.parse(raw || '[]')
        return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
    } catch {
        return []
    }
}

function relativeTime(isoStr: string | null | undefined): string {
    if (!isoStr) return ''
    const diff = Date.now() - new Date(isoStr).getTime()
    const m = Math.floor(diff / 60_000)
    if (m < 1) return 'just now'
    if (m < 60) return `${m}m ago`
    const h = Math.floor(m / 60)
    if (h < 24) return `${h}h ago`
    const d = Math.floor(h / 24)
    if (d < 7) return `${d}d ago`
    return `${Math.floor(d / 7)}w ago`
}

function isFresh(isoStr: string | null | undefined): boolean {
    if (!isoStr) return false
    return Date.now() - new Date(isoStr).getTime() < 86_400_000
}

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

function setSearchValues(val: string): void {
    el<HTMLInputElement>('#search-desktop').value = val
    el<HTMLInputElement>('#search-mobile').value = val
}

function syncUrl(push = false): void {
    const base = state.currentTag ? `/n/${encodeURIComponent(state.currentTag)}` : '/n'
    const query = state.currentView === 'feed' && state.currentSource
        ? `?source=${encodeURIComponent(state.currentSource)}`
        : ''
    const url = base + query
    const historyState = { tag: state.currentTag, view: state.currentView, source: state.currentSource }
    if (push) history.pushState(historyState, '', url)
    else history.replaceState(historyState, '', url)
}

function applyHeaderMeta(): void {
    const titleEl = el('#page-title')
    const dSearch = el<HTMLInputElement>('#search-desktop')
    const mSearch = el<HTMLInputElement>('#search-mobile')
    const feedBtn = el('#btn-view-feed')
    const topicsBtn = el('#btn-view-topics')

    const activeCls = 'px-3 py-1 rounded-full font-semibold bg-white text-g-black shadow-xs transition-colors'
    const inactiveCls = 'px-3 py-1 rounded-full font-medium text-g-gray hover:text-g-black transition-colors'
    feedBtn.className = state.currentView === 'feed' ? activeCls : inactiveCls
    topicsBtn.className = state.currentView !== 'feed' ? activeCls : inactiveCls

    if (state.currentView === 'feed') {
        document.title = 'News — Lumin'
        titleEl.textContent = 'News'
        dSearch.placeholder = 'Search articles…'
        mSearch.placeholder = 'Search articles…'
    } else if (!state.currentTag) {
        document.title = 'Topics · News — Lumin'
        titleEl.textContent = 'Topics'
        dSearch.placeholder = 'Filter topics…'
        mSearch.placeholder = 'Filter topics…'
    } else {
        document.title = `#${state.currentTag} · News — Lumin`
        titleEl.textContent = `#${state.currentTag}`
        dSearch.placeholder = `Filter in #${state.currentTag}…`
        mSearch.placeholder = `Filter in #${state.currentTag}…`
    }
}

// ── Clip to Bookmarks ─────────────────────────────────────────────────────────

function setClipped(btn: HTMLButtonElement): void {
    btn.innerHTML = CHECK_SVG
    btn.title = 'Already in Mine'
    btn.className = btn.className
        .replace('text-g-gray', 'text-green-500')
        .replace('opacity-0', 'opacity-100')
        .replace('sm:opacity-0', 'opacity-100')
    btn.dataset.clipped = '1'
}

async function clipBookmark(btn: HTMLButtonElement): Promise<void> {
    if (btn.dataset.clipping || btn.dataset.clipped) return
    btn.dataset.clipping = '1'
    btn.innerHTML = SPIN_SVG

    const url = btn.dataset.url || ''
    const title = btn.dataset.title || ''
    const tags = parseJsonArr(btn.dataset.tags)
    const slug = makeSlug(url)
    const body = { url, title: title || undefined, tag_list: tags, is_public: true, slug }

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
        btn.title = res.status === 401 ? 'Sign in to clip' : 'Clip failed — try again'
        btn.className = btn.className.replace('text-g-gray', 'text-red-400')
        setTimeout(() => {
            btn.innerHTML = CLIP_SVG
            btn.className = btn.className.replace('text-red-400', 'text-g-gray')
            btn.title = 'Clip to bookmarks'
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
            // non-critical
        }
    }))
}

// ── Sources Sidebar & Drawer ──────────────────────────────────────────────────

function openSourceDrawer(open: boolean): void {
    const sb = el('#source-sidebar')
    const scrim = el('#source-scrim')
    sb.classList.toggle('-translate-x-full', !open)
    sb.classList.toggle('translate-x-0', open)
    scrim.classList.toggle('hidden', !open)
}

function renderSourceList(): void {
    if (!state.sourcesCache) return
    const rows: RssSource[] = [{ id: '', name: 'All Sources', count: state.sourcesCache.total }, ...state.sourcesCache.sources]
    el('#source-list').innerHTML = rows.map((s) => {
        const active = String(s.id) === state.currentSource
        return `
            <button type="button" data-source-id="${escHtml(String(s.id))}"
                class="source-btn text-left text-xs sm:text-sm px-3 py-2 rounded-[10px] font-medium transition-colors flex items-center justify-between gap-2 ${
                    active ? 'bg-g-blue text-white' : 'text-g-gray hover:bg-[#F3F4F6] hover:text-g-black'
                }">
                <span class="truncate">${safeHtml(s.name)}</span>
                <span class="text-xs flex-shrink-0 tabular-nums ${active ? 'opacity-85' : 'text-g-gray'}">${s.count}</span>
            </button>`
    }).join('')
}

async function loadSources(): Promise<void> {
    if (state.sourcesCache) { renderSourceList(); return }
    try {
        const res = await fetch('/api/n/sources')
        if (!res.ok) return
        state.sourcesCache = (await res.json()) as { sources: RssSource[]; total: number }
        renderSourceList()
    } catch {
        // non-critical
    }
}

// ── Item & Card Renderers ─────────────────────────────────────────────────────

function renderOriginalRssPanel(item: RssItem, tagsArr: string[]): string {
    const origTags = tagsArr
        .map((t) => t.split(':')[0]!.toLowerCase())
        .map((t) => `<span class="text-[10px] text-g-gray/70 bg-gray-100 px-1.5 py-0.5 rounded-full">#${safeHtml(t)}</span>`)
        .join('')
    return `
        <div class="dev-original hidden mt-1.5 pt-2 border-t border-dashed border-amber-200/80">
            <div class="text-[10px] font-semibold text-amber-600 uppercase tracking-wider mb-1">Original RSS</div>
            ${item.summary ? `<p class="text-xs text-g-gray/80 leading-relaxed mb-1">${safeHtml(item.summary)}</p>` : '<p class="text-xs text-g-gray/50 italic mb-1">no summary</p>'}
            ${origTags ? `<div class="flex flex-wrap gap-1">${origTags}</div>` : '<span class="text-[10px] text-g-gray/50 italic">no tags</span>'}
        </div>`
}

function renderFeedItem(item: RssItem): string {
    const freshBadge = isFresh(item.published_at)
        ? '<span class="text-[9px] font-bold bg-g-blue text-white px-1.5 py-0.5 rounded-full flex-shrink-0">NEW</span>'
        : ''
    const relTime = relativeTime(item.published_at)
    const feedLabel = item.feed_name ? `<span class="text-[11px] text-g-gray/75 flex-shrink-0">${safeHtml(item.feed_name)}</span>` : ''
    const tagsArr = parseJsonArr(item.tag_list)
    const aiTagsArr = parseJsonArr(item.ai_tags)
    const tagPills = aiTagsArr
        .map((t) => t.split(':')[0]!.toLowerCase())
        .slice(0, 6)
        .map((tag) => `<button type="button" data-tag="${safeHtml(tag)}" class="tag-nav-btn text-[10px] font-medium text-purple-700 bg-purple-50 hover:bg-purple-100 border border-purple-100 px-2 py-0.5 rounded-full transition-colors">✦ ${safeHtml(tag)}</button>`)
        .join('')

    const displaySummary = item.ai_summary || item.summary
    const hasAi = Boolean(item.ai_summary || aiTagsArr.length)
    const aiBadge = hasAi ? '<span class="bg-purple-50 text-purple-700 text-[11px] font-medium px-1.5 py-0.5 rounded-full border border-purple-100 flex-shrink-0" title="AI enriched">✦</span>' : ''
    const srcBtn = hasAi ? '<button type="button" class="dev-toggle text-[10px] font-mono text-amber-600 bg-amber-50 hover:bg-amber-100 px-1.5 py-0.5 rounded transition-colors flex-shrink-0" title="Show original RSS data">src</button>' : ''
    const clipBtn = `<button type="button" class="clip-btn flex-shrink-0 p-1 sm:opacity-0 group-hover:opacity-100 text-g-gray hover:text-g-blue transition-all rounded"
        data-url="${escHtml(item.url)}" data-title="${safeHtml(item.title || '')}" data-tags="${escHtml(JSON.stringify(tagsArr))}"
        title="Clip to bookmarks">${CLIP_SVG}</button>`

    return `
        <article class="link-row group flex flex-col gap-1.5 px-4 py-3.5 bg-white border border-g-border rounded-[14px] hover:border-g-blue/40 card-glow transition-colors">
            <div class="flex items-start gap-2">
                <a href="${escHtml(item.url)}" target="_blank" rel="noopener noreferrer"
                    class="flex-1 text-sm text-g-black group-hover:text-g-blue transition-colors leading-snug font-semibold min-w-0 break-words">
                    ${safeHtml(item.title || item.url)}
                </a>
                ${aiBadge}${srcBtn}${clipBtn}
            </div>
            ${displaySummary ? `<p class="text-xs text-g-gray leading-relaxed line-clamp-4">${safeHtml(displaySummary)}</p>` : ''}
            <div class="flex flex-wrap items-center gap-1.5 mt-0.5">
                ${freshBadge}
                ${relTime ? `<span class="text-[11px] text-g-gray/75">${escHtml(relTime)}</span>` : ''}
                ${feedLabel}
                ${tagPills ? `<span class="text-g-border select-none">·</span>${tagPills}` : ''}
            </div>
            ${hasAi ? renderOriginalRssPanel(item, tagsArr) : ''}
        </article>`
}

function renderTopicCard(group: TopicGroup): string {
    const rows = group.items.map((item) => {
        const freshBadge = isFresh(item.published_at)
            ? '<span class="text-[9px] font-bold bg-g-blue text-white px-1.5 py-0.5 rounded-full flex-shrink-0">NEW</span>'
            : ''
        const relTime = relativeTime(item.published_at)
        const feedLabel = item.feed_name ? `<span class="text-[10px] text-g-gray/70">${safeHtml(item.feed_name)}</span>` : ''
        const tagsArr = parseJsonArr(item.tag_list)
        const aiTagsArr = parseJsonArr(item.ai_tags)
        const displaySummary = item.ai_summary || item.summary
        const hasAi = Boolean(item.ai_summary || aiTagsArr.length)
        const aiBadge = hasAi ? '<span class="bg-purple-50 text-purple-700 text-[10px] px-1.5 py-0.5 rounded-full border border-purple-100 flex-shrink-0">✦</span>' : ''
        const srcBtn = hasAi ? '<button type="button" class="dev-toggle text-[10px] font-mono text-amber-600 bg-amber-50 hover:bg-amber-100 px-1.5 py-0.5 rounded flex-shrink-0">src</button>' : ''
        const clipBtn = `<button type="button" class="clip-btn flex-shrink-0 p-1 sm:opacity-0 group-hover:opacity-100 text-g-gray hover:text-g-blue transition-all rounded"
            data-url="${escHtml(item.url)}" data-title="${safeHtml(item.title || '')}" data-tags="${escHtml(JSON.stringify(tagsArr))}"
            title="Clip to bookmarks">${CLIP_SVG}</button>`

        return `
            <div class="link-row group flex flex-col gap-1 px-2 py-2 -mx-2 rounded-[10px] hover:bg-blue-50/70 transition-colors">
                <div class="flex items-start gap-2">
                    <a href="${escHtml(item.url)}" target="_blank" rel="noopener noreferrer"
                        class="flex-1 text-sm text-g-black group-hover:text-g-blue leading-snug font-medium min-w-0 break-words">
                        ${safeHtml(item.title || item.url)}
                    </a>
                    ${aiBadge}${srcBtn}${clipBtn}
                </div>
                ${displaySummary ? `<p class="text-xs text-g-gray leading-relaxed line-clamp-2">${safeHtml(displaySummary)}</p>` : ''}
                <div class="flex items-center gap-2 mt-0.5">
                    ${freshBadge}
                    ${relTime ? `<span class="text-[10px] text-g-gray/75">${escHtml(relTime)}</span>` : ''}
                    ${feedLabel}
                </div>
                ${hasAi ? renderOriginalRssPanel(item, tagsArr) : ''}
            </div>`
    }).join('')

    return `
        <div class="bg-white border border-g-border rounded-[18px] p-5 card-glow">
            <button type="button" data-tag="${safeHtml(group.name.toLowerCase())}"
                class="tag-nav-btn text-[11px] font-semibold text-g-gray uppercase tracking-widest mb-3 leading-none hover:text-g-blue transition-colors text-left w-full">
                #${safeHtml(group.name)}
            </button>
            <div class="space-y-1">${rows}</div>
        </div>`
}

// ── Views (Feed / Topics Landing / Topic Detail / Search) ─────────────────────

function applyFeedSort(): void {
    const sortVal = el<HTMLSelectElement>('#feed-sort').value
    const sorted = [...state.feedItems]
    if (sortVal === 'website') {
        sorted.sort((a, b) => {
            const fa = (a.feed_name || '').toLowerCase()
            const fb = (b.feed_name || '').toLowerCase()
            if (fa !== fb) return fa < fb ? -1 : 1
            return new Date(b.published_at || 0).getTime() - new Date(a.published_at || 0).getTime()
        })
    }
    el('#card-grid').innerHTML = sorted.map(renderFeedItem).join('')
    void markAlreadyClipped()
}

async function loadFeedView(): Promise<void> {
    el('#source-sidebar').classList.remove('hidden')
    el('#source-sidebar').classList.add('flex')
    void loadSources()

    el('#grid').classList.add('hidden')
    el('#feed-subheading').classList.add('hidden')
    el('#empty').classList.add('hidden')
    el('#loading').classList.remove('hidden')

    try {
        const q = state.currentSource ? `?feed_id=${encodeURIComponent(state.currentSource)}` : ''
        const res = await fetch(`/api/n/recent${q}`)
        el('#loading').classList.add('hidden')
        if (!res.ok) { el('#empty').classList.remove('hidden'); return }

        const { items = [], total } = (await res.json()) as { items?: RssItem[]; total?: number }
        if (!items.length) {
            const srcName = state.currentSource && state.sourcesCache
                ? state.sourcesCache.sources.find((s) => String(s.id) === state.currentSource)?.name
                : null
            el('#empty-headline').textContent = srcName ? `No articles from ${srcName}` : 'No news yet'
            el('#empty').classList.remove('hidden')
            return
        }

        state.feedItems = items
        const dbTotal = total ?? items.length
        el('#feed-count').textContent = items.length < dbTotal
            ? `${items.length} of ${dbTotal} articles`
            : `${dbTotal} article${dbTotal === 1 ? '' : 's'}`

        const grid = el('#card-grid')
        grid.className = 'flex flex-col gap-2.5 max-w-2xl mx-auto lg:mx-0 w-full'
        grid.removeAttribute('style')
        applyFeedSort()
        setSearchValues('')
        el('#grid').classList.remove('hidden')
        el('#feed-subheading').classList.remove('hidden')
    } catch {
        el('#loading').classList.add('hidden')
        el('#empty').classList.remove('hidden')
    }
}

async function searchFeed(q: string): Promise<void> {
    el('#loading').classList.remove('hidden')
    el('#grid').classList.add('hidden')
    try {
        const src = state.currentSource ? `&feed_id=${encodeURIComponent(state.currentSource)}` : ''
        const res = await fetch(`/api/n/search?q=${encodeURIComponent(q)}${src}`)
        el('#loading').classList.add('hidden')
        if (!res.ok) { el('#grid').classList.remove('hidden'); return }
        const { items = [], total = 0 } = (await res.json()) as { items?: RssItem[]; total?: number }
        const grid = el('#card-grid')
        grid.className = 'flex flex-col gap-2.5 max-w-2xl mx-auto lg:mx-0 w-full'
        grid.removeAttribute('style')
        grid.innerHTML = items.length
            ? items.map(renderFeedItem).join('')
            : `<p class="text-center text-sm text-g-gray py-10">No articles matching “${escHtml(q)}”</p>`
        el('#feed-count').textContent = items.length < total
            ? `${items.length} of ${total} articles`
            : `${total} article${total === 1 ? '' : 's'}`
        el('#grid').classList.remove('hidden')
        void markAlreadyClipped()
    } catch {
        el('#loading').classList.add('hidden')
        el('#grid').classList.remove('hidden')
    }
}

async function loadTopicsLanding(): Promise<void> {
    el('#source-sidebar').classList.add('hidden')
    el('#source-sidebar').classList.remove('flex')
    openSourceDrawer(false)
    el('#feed-subheading').classList.add('hidden')
    el('#grid').classList.add('hidden')
    el('#empty').classList.add('hidden')
    el('#loading').classList.remove('hidden')

    try {
        const res = await fetch('/api/n')
        el('#loading').classList.add('hidden')
        if (!res.ok) { el('#empty').classList.remove('hidden'); return }
        const { tags = [] } = (await res.json()) as { tags?: { tag: string; count: number }[] }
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
    } catch {
        el('#loading').classList.add('hidden')
        el('#empty').classList.remove('hidden')
    }
}

async function loadTopicDetail(): Promise<void> {
    el('#source-sidebar').classList.add('hidden')
    el('#source-sidebar').classList.remove('flex')
    openSourceDrawer(false)
    el('#feed-subheading').classList.add('hidden')
    el('#grid').classList.add('hidden')
    el('#empty').classList.add('hidden')
    el('#loading').classList.remove('hidden')

    try {
        const res = await fetch(`/api/n/${encodeURIComponent(state.currentTag)}`)
        el('#loading').classList.add('hidden')
        if (!res.ok) { el('#empty').classList.remove('hidden'); return }
        const { groups = [] } = (await res.json()) as { groups?: TopicGroup[] }
        if (!groups.length) {
            el('#empty-headline').textContent = `No articles for #${state.currentTag}`
            el('#empty').classList.remove('hidden')
            return
        }

        const grid = el('#card-grid')
        grid.className = 'grid gap-4'
        grid.style.gridTemplateColumns = 'repeat(auto-fill, minmax(280px, 1fr))'
        grid.innerHTML = groups.map(renderTopicCard).join('')
        setSearchValues('')
        el('#grid').classList.remove('hidden')
        void markAlreadyClipped()
    } catch {
        el('#loading').classList.add('hidden')
        el('#empty').classList.remove('hidden')
    }
}

function filterTopicsClientSide(query: string): void {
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
            const show = !terms.length || terms.every((t) => text.includes(t))
            row.style.display = show ? '' : 'none'
            if (show) anyVisible = true
        })
        card.style.display = anyVisible ? '' : 'none'
    })
}

async function renderCurrentView(): Promise<void> {
    applyHeaderMeta()
    if (state.currentView === 'feed') await loadFeedView()
    else if (!state.currentTag) await loadTopicsLanding()
    else await loadTopicDetail()
}

// ── Event Wiring ──────────────────────────────────────────────────────────────

function handleSearchInput(value: string): void {
    setSearchValues(value)
    if (state.currentView !== 'feed') {
        filterTopicsClientSide(value)
        return
    }
    if (searchTimer) clearTimeout(searchTimer)
    const q = value.trim()
    if (!q) {
        applyFeedSort()
        el('#feed-count').textContent = `${state.feedItems.length} article${state.feedItems.length === 1 ? '' : 's'}`
        return
    }
    searchTimer = setTimeout(() => { void searchFeed(q) }, 280)
}

function bindEvents(): void {
    el('#btn-view-feed').addEventListener('click', () => {
        if (state.currentView === 'feed' && !state.currentTag) return
        state.currentView = 'feed'
        state.currentTag = ''
        syncUrl(true)
        void renderCurrentView()
    })
    el('#btn-view-topics').addEventListener('click', () => {
        if (state.currentView === 'topics' && !state.currentTag) return
        state.currentView = 'topics'
        state.currentTag = ''
        syncUrl(true)
        void renderCurrentView()
    })

    el('#btn-mobile-search').addEventListener('click', () => {
        const bar = el('#mobile-search-bar')
        const opened = bar.classList.toggle('hidden') === false
        if (opened) el<HTMLInputElement>('#search-mobile').focus()
    })
    el<HTMLInputElement>('#search-desktop').addEventListener('input', (e) => handleSearchInput((e.target as HTMLInputElement).value))
    el<HTMLInputElement>('#search-mobile').addEventListener('input', (e) => handleSearchInput((e.target as HTMLInputElement).value))

    el<HTMLSelectElement>('#feed-sort').addEventListener('change', applyFeedSort)
    el('#btn-source-drawer').addEventListener('click', () => openSourceDrawer(true))
    el('#btn-close-sources').addEventListener('click', () => openSourceDrawer(false))
    el('#source-scrim').addEventListener('click', () => openSourceDrawer(false))

    el('#source-sidebar').addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.source-btn')
        if (!btn) return
        openSourceDrawer(false)
        const nextSrc = btn.dataset.sourceId || ''
        if (nextSrc === state.currentSource) return
        state.currentSource = nextSrc
        syncUrl(true)
        renderSourceList()
        void loadFeedView()
    })

    el('#btn-empty-reset').addEventListener('click', () => {
        state.currentView = 'feed'
        state.currentTag = ''
        state.currentSource = ''
        syncUrl(true)
        renderSourceList()
        void renderCurrentView()
    })

    el('#card-grid').addEventListener('click', (e) => {
        const t = e.target as HTMLElement
        const tagBtn = t.closest<HTMLButtonElement>('.tag-nav-btn')
        if (tagBtn?.dataset.tag) {
            state.currentTag = tagBtn.dataset.tag
            state.currentView = 'topics'
            syncUrl(true)
            void renderCurrentView()
            return
        }
        const clipBtn = t.closest<HTMLButtonElement>('.clip-btn')
        if (clipBtn) {
            e.preventDefault()
            void clipBookmark(clipBtn)
            return
        }
        const devToggle = t.closest<HTMLButtonElement>('.dev-toggle')
        if (devToggle) {
            const panel = devToggle.closest('.link-row')?.querySelector('.dev-original')
            if (panel) {
                const hidden = panel.classList.toggle('hidden')
                devToggle.textContent = hidden ? 'src' : 'src ▲'
            }
        }
    })

    window.addEventListener('popstate', (e) => {
        const st = e.state as { tag?: string; view?: 'feed' | 'topics'; source?: string } | null
        if (st) {
            state.currentTag = st.tag ?? ''
            state.currentView = st.view ?? (st.tag ? 'topics' : 'feed')
            state.currentSource = st.source ?? ''
        } else {
            state.currentTag = tagFromPath()
            state.currentView = state.currentTag ? 'topics' : 'feed'
            state.currentSource = state.currentView === 'feed'
                ? (new URLSearchParams(location.search).get('source') || '')
                : ''
        }
        renderSourceList()
        void renderCurrentView()
    })
}

// ── Boot ──────────────────────────────────────────────────────────────────────

async function boot(): Promise<void> {
    initSuiteMenu('news')

    // News is public-accessible; check session optionally to enable clip-to-bookmarks & admin menu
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
    await renderCurrentView()
}

void boot()
