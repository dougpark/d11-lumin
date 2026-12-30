import { api, apiError } from './api.ts'
import { escHtml } from './dom.ts'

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
    device: string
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

export type SlugReportOptions = {
    apiBase: string
    isGlobal: boolean
}

const fmt = (n: number | undefined | null) => Number(n ?? 0).toLocaleString()

function normalizeSlugInput(raw: string): string {
    const trimmed = raw.trim()
    const match = trimmed.match(/(?:https?:\/\/[^/]+)?\/(?:go|l)\/([^/?#]+)/i)
    return (match?.[1] ?? trimmed).replace(/^\/+/, '').trim()
}

function fmtDateTime(iso: string | null | undefined): string {
    if (!iso) return '—'
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return iso
    return d.toLocaleString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
    })
}

function fmtShortDate(ymd: string): string {
    const d = new Date(`${ymd}T00:00:00Z`)
    if (Number.isNaN(d.getTime())) return ymd
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
}

export async function loadSlugReportInitial(apiBase: string): Promise<SlugSearchItem[]> {
    const res = await api('GET', `${apiBase}/slugs?limit=12`)
    if (!res.ok) throw new Error(await apiError(res))
    const json = (await res.json()) as { data?: SlugSearchItem[] }
    return json.data || []
}

function renderSlugList(items: SlugSearchItem[], activeSlug: string, isGlobal: boolean, query: string): string {
    if (!items.length) {
        return `<p class="text-xs text-g-gray py-2">${
            query ? `No slugs matching "${escHtml(query)}".` : 'No short links found yet.'
        }</p>`
    }

    return `
        <div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            ${items.map((item) => {
                const isActive = item.slug.toLowerCase() === activeSlug.toLowerCase()
                return `
                    <button type="button" data-pick-slug="${escHtml(item.slug)}"
                        class="text-left rounded-[12px] border px-3 py-2.5 transition-colors ${
                            isActive
                                ? 'border-g-blue bg-blue-50/70'
                                : 'border-g-border bg-[#F8F9FA] hover:border-g-blue/60 hover:bg-white'
                        }">
                        <div class="flex items-center justify-between gap-2">
                            <span class="font-mono text-xs font-semibold text-g-blue truncate">/go/${escHtml(item.slug)}</span>
                            <span class="text-[11px] font-semibold text-g-black tabular-nums flex-shrink-0">${fmt(item.hit_count)} ${item.hit_count === 1 ? 'hit' : 'hits'}</span>
                        </div>
                        <p class="text-xs text-g-gray truncate mt-0.5">${escHtml(item.title || item.url)}</p>
                        ${isGlobal ? `<p class="text-[11px] text-g-gray/80 mt-0.5 truncate">@${escHtml(item.owner_handle)}</p>` : ''}
                    </button>`
            }).join('')}
        </div>`
}

function renderBreakdownCard(title: string, items: SlugReportBreakdownItem[], total: number): string {
    return `
        <div class="rounded-[18px] border border-g-border bg-white p-5">
            <h4 class="text-sm font-semibold text-g-black">${escHtml(title)}</h4>
            ${
                items.length === 0
                    ? '<p class="text-xs text-g-gray mt-3">No click data in this range.</p>'
                    : `<div class="mt-3 space-y-2.5">
                        ${items.map((it) => {
                            const pct = total > 0 ? Math.round((it.count / total) * 100) : 0
                            return `
                                <div>
                                    <div class="flex items-center justify-between gap-2 text-xs">
                                        <span class="text-g-black font-medium truncate" title="${escHtml(it.name)}">${escHtml(it.name)}</span>
                                        <span class="text-g-gray tabular-nums flex-shrink-0">${fmt(it.count)} (${pct}%)</span>
                                    </div>
                                    <div class="mt-1 h-1.5 w-full rounded-full bg-[#F0F2F5] overflow-hidden">
                                        <div class="h-full rounded-full bg-g-blue" style="width:${Math.max(pct, it.count > 0 ? 3 : 0)}%"></div>
                                    </div>
                                </div>`
                        }).join('')}
                    </div>`
            }
        </div>`
}

function renderDailyChart(daily: SlugReportDailyItem[]): string {
    if (!daily.length) {
        return `
            <div class="rounded-[18px] border border-g-border bg-white p-5">
                <h4 class="text-sm font-semibold text-g-black">Clicks Over Time</h4>
                <p class="text-xs text-g-gray mt-3">No click events recorded in this date range.</p>
            </div>`
    }

    const maxVal = Math.max(...daily.map((d) => d.total), 1)
    const firstLabel = fmtShortDate(daily[0]!.date)
    const lastLabel = fmtShortDate(daily[daily.length - 1]!.date)

    return `
        <div class="rounded-[18px] border border-g-border bg-white p-5">
            <div class="flex items-center justify-between gap-2">
                <h4 class="text-sm font-semibold text-g-black">Clicks Over Time</h4>
                <span class="text-[11px] text-g-gray">${daily.length} active ${daily.length === 1 ? 'day' : 'days'} · peak ${fmt(maxVal)}/day</span>
            </div>
            <div class="mt-4 h-36 flex items-end gap-1 overflow-x-auto pb-1">
                ${daily.map((d) => {
                    const heightPct = Math.max(6, Math.round((d.total / maxVal) * 100))
                    const tip = `${d.date}: ${d.total} click${d.total === 1 ? '' : 's'} (${d.humans} human, ${d.bots} bot)`
                    return `
                        <div class="flex-1 min-w-[8px] max-w-[36px] h-full flex flex-col justify-end group" title="${escHtml(tip)}">
                            <div class="w-full rounded-t-[4px] bg-g-blue/85 group-hover:bg-g-blue transition-colors" style="height:${heightPct}%"></div>
                        </div>`
                }).join('')}
            </div>
            <div class="mt-1.5 flex items-center justify-between text-[11px] text-g-gray">
                <span>${escHtml(firstLabel)}</span>
                <span>${escHtml(lastLabel)}</span>
            </div>
        </div>`
}

function renderReportDetail(report: SlugClickReport, isGlobal: boolean): string {
    const bm = report.bookmark
    const s = report.summary
    const pg = report.pagination
    const shortUrl = `${location.origin}/go/${encodeURIComponent(bm.slug)}`
    const rangeLabel = report.filters.days ? `Last ${report.filters.days}d` : 'All time'

    return `
        <div class="space-y-5">
            <!-- Bookmark Header -->
            <div class="rounded-[18px] border border-g-border bg-white p-5 space-y-3">
                <div class="flex flex-wrap items-start justify-between gap-3">
                    <div class="min-w-0">
                        <div class="flex flex-wrap items-center gap-2">
                            <a href="${escHtml(shortUrl)}" target="_blank" rel="noopener noreferrer"
                                class="font-mono text-sm font-semibold text-g-blue hover:underline break-all">
                                /go/${escHtml(bm.slug)} ↗
                            </a>
                            <span class="text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                                bm.is_public === 1 ? 'bg-green-50 text-green-700' : 'bg-gray-100 text-g-gray'
                            }">${bm.is_public === 1 ? 'Public' : 'Private'}</span>
                            ${isGlobal ? `<span class="text-[11px] font-medium px-2 py-0.5 rounded-full bg-blue-50 text-g-blue">@${escHtml(bm.owner_handle)}</span>` : ''}
                        </div>
                        ${bm.title ? `<p class="text-sm font-semibold text-g-black mt-1">${escHtml(bm.title)}</p>` : ''}
                        <a href="${escHtml(bm.url)}" target="_blank" rel="noopener noreferrer"
                            class="text-xs text-g-gray hover:text-g-blue hover:underline break-all block mt-0.5">
                            ${escHtml(bm.url)}
                        </a>
                    </div>
                    <button id="btn-copy-slug-url" type="button" data-url="${escHtml(shortUrl)}"
                        class="rounded-full border border-g-border hover:border-g-blue text-g-black hover:text-g-blue px-3.5 py-1.5 text-xs font-medium transition-colors flex-shrink-0">
                        Copy /go/ link
                    </button>
                </div>

                <!-- Summary KPIs -->
                <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 pt-2">
                    <div class="bg-[#F7F8FA] rounded-[12px] p-3">
                        <p class="text-xs text-g-gray">Clicks (${escHtml(rangeLabel)})</p>
                        <p class="text-2xl font-bold text-g-black mt-1 tabular-nums">${fmt(s.total_clicks)}</p>
                    </div>
                    <div class="bg-[#F7F8FA] rounded-[12px] p-3">
                        <p class="text-xs text-g-gray">Human Clicks</p>
                        <p class="text-2xl font-bold text-g-black mt-1 tabular-nums">${fmt(s.human_clicks)}</p>
                    </div>
                    <div class="bg-[#F7F8FA] rounded-[12px] p-3">
                        <p class="text-xs text-g-gray">Bots / Previews</p>
                        <p class="text-2xl font-bold text-g-black mt-1 tabular-nums">${fmt(s.bot_clicks)}</p>
                    </div>
                    <div class="bg-[#F7F8FA] rounded-[12px] p-3">
                        <p class="text-xs text-g-gray">All-Time Hits</p>
                        <p class="text-2xl font-bold text-g-black mt-1 tabular-nums">${fmt(s.all_time_hits)}</p>
                    </div>
                    <div class="bg-[#F7F8FA] rounded-[12px] p-3 col-span-2 sm:col-span-1">
                        <p class="text-xs text-g-gray">Last Clicked</p>
                        <p class="text-xs font-semibold text-g-black mt-2">${escHtml(fmtDateTime(s.last_click_at || bm.last_accessed))}</p>
                    </div>
                </div>
                ${s.truncated ? '<p class="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-[10px] px-3 py-1.5">Showing breakdown from the 5,000 most recent clicks in this range.</p>' : ''}
            </div>

            <!-- Daily Chart -->
            ${renderDailyChart(report.daily)}

            <!-- Breakdowns -->
            <div class="grid gap-4 md:grid-cols-2">
                ${renderBreakdownCard('Browsers', report.browsers, s.total_clicks)}
                ${renderBreakdownCard('Operating Systems', report.operating_systems, s.total_clicks)}
                ${renderBreakdownCard('Devices', report.devices, s.total_clicks)}
                ${renderBreakdownCard('Top Referrers', report.referrers, s.total_clicks)}
            </div>

            <!-- Click History Table -->
            <div class="rounded-[18px] border border-g-border bg-white p-5 space-y-3">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <h4 class="text-sm font-semibold text-g-black">Click History</h4>
                    <span class="text-xs text-g-gray tabular-nums">
                        ${pg.total === 0 ? '0 events' : `Page ${pg.page} of ${pg.total_pages} (${fmt(pg.total)} events)`}
                    </span>
                </div>

                ${
                    report.events.length === 0
                        ? '<p class="text-xs text-g-gray py-4">No click events match the current filters.</p>'
                        : `<div class="overflow-x-auto">
                            <table class="w-full text-left border-collapse text-xs">
                                <thead>
                                    <tr class="border-b border-g-border text-[11px] uppercase tracking-wider text-g-gray">
                                        <th class="py-2 pr-3 font-semibold">Date &amp; Time</th>
                                        <th class="py-2 pr-3 font-semibold">Browser / OS</th>
                                        <th class="py-2 pr-3 font-semibold">Device</th>
                                        <th class="py-2 pr-3 font-semibold">Referrer</th>
                                        <th class="py-2 font-semibold">User-Agent</th>
                                    </tr>
                                </thead>
                                <tbody class="divide-y divide-g-border/60">
                                    ${report.events.map((ev) => {
                                        const isHttpRef = ev.referrer && /^https?:\/\//i.test(ev.referrer)
                                        return `
                                            <tr class="hover:bg-[#F8F9FA]">
                                                <td class="py-2.5 pr-3 whitespace-nowrap text-g-black font-medium tabular-nums">${escHtml(fmtDateTime(ev.clicked_at))}</td>
                                                <td class="py-2.5 pr-3 whitespace-nowrap text-g-black">
                                                    <span>${escHtml(ev.browser)}</span>
                                                    <span class="text-g-gray"> · ${escHtml(ev.os)}</span>
                                                </td>
                                                <td class="py-2.5 pr-3 whitespace-nowrap">
                                                    <span class="inline-block px-2 py-0.5 rounded-full text-[11px] font-medium ${
                                                        ev.is_bot
                                                            ? 'bg-amber-50 text-amber-700'
                                                            : 'bg-[#F0F2F5] text-g-black'
                                                    }">${escHtml(ev.device)}</span>
                                                </td>
                                                <td class="py-2.5 pr-3 max-w-[180px] truncate" title="${escHtml(ev.referrer || 'Direct')}">
                                                    ${
                                                        isHttpRef
                                                            ? `<a href="${escHtml(ev.referrer)}" target="_blank" rel="noopener noreferrer" class="text-g-blue hover:underline">${escHtml(ev.referrer_host)}</a>`
                                                            : `<span class="text-g-gray">${escHtml(ev.referrer_host)}</span>`
                                                    }
                                                </td>
                                                <td class="py-2.5 max-w-[260px] truncate font-mono text-[11px] text-g-gray" title="${escHtml(ev.user_agent || '—')}">
                                                    ${escHtml(ev.user_agent || '—')}
                                                </td>
                                            </tr>`
                                    }).join('')}
                                </tbody>
                            </table>
                        </div>`
                }

                ${
                    pg.total_pages > 1
                        ? `<div class="flex items-center justify-end gap-2 pt-2">
                            <button type="button" id="btn-slug-page-prev" ${pg.page <= 1 ? 'disabled' : ''}
                                class="rounded-full border border-g-border px-3.5 py-1.5 text-xs font-medium text-g-black hover:border-g-blue disabled:opacity-40 disabled:pointer-events-none">
                                ← Prev
                            </button>
                            <button type="button" id="btn-slug-page-next" ${pg.page >= pg.total_pages ? 'disabled' : ''}
                                class="rounded-full border border-g-border px-3.5 py-1.5 text-xs font-medium text-g-black hover:border-g-blue disabled:opacity-40 disabled:pointer-events-none">
                                Next →
                            </button>
                        </div>`
                        : ''
                }
            </div>
        </div>`
}

export function renderSlugReportSection(initialSlugs: SlugSearchItem[], opts: { isGlobal: boolean }): string {
    return `
        <section class="space-y-5">
            <div class="rounded-[18px] border border-g-border bg-white p-5 space-y-4">
                <div class="flex flex-col sm:flex-row gap-2.5">
                    <div class="flex-1 flex items-center rounded-[12px] border border-g-border bg-[#F8F9FA] focus-within:border-g-blue focus-within:bg-white overflow-hidden">
                        <span class="pl-3 pr-1 text-xs font-mono text-g-gray select-none">/go/</span>
                        <input id="slug-report-input" type="text" autocomplete="off" spellcheck="false"
                            placeholder="Search slug or title (e.g. cowboys)…"
                            class="w-full bg-transparent py-2 pr-3 text-sm text-g-black focus:outline-none">
                    </div>
                    <div class="flex items-center gap-2">
                        <select id="slug-report-days"
                            class="rounded-[12px] border border-g-border bg-[#F8F9FA] px-3 py-2 text-xs font-medium text-g-black focus:outline-none focus:border-g-blue">
                            <option value="7">Last 7 days</option>
                            <option value="30" selected>Last 30 days</option>
                            <option value="90">Last 90 days</option>
                            <option value="all">All time</option>
                        </select>
                        <button id="btn-slug-report-search" type="button"
                            class="rounded-full bg-g-blue hover:bg-blue-600 text-white text-xs font-semibold px-4 py-2 transition-colors whitespace-nowrap">
                            View Report
                        </button>
                    </div>
                </div>

                <div class="flex flex-wrap items-center justify-between gap-2">
                    <p id="slug-list-heading" class="text-[11px] font-semibold uppercase tracking-wider text-g-gray">
                        ${opts.isGlobal ? 'Top Short Links (All Users)' : 'Your Top Short Links'}
                    </p>
                    <label class="inline-flex items-center gap-2 text-xs text-g-gray cursor-pointer select-none">
                        <input id="slug-report-exclude-bots" type="checkbox" class="rounded border-g-border text-g-blue focus:ring-g-blue">
                        <span>Hide bots &amp; previews</span>
                    </label>
                </div>

                <div id="slug-report-list">
                    ${renderSlugList(initialSlugs, '', opts.isGlobal, '')}
                </div>
            </div>

            <div id="slug-report-detail">
                <div class="rounded-[18px] border border-g-border bg-white p-8 text-center text-sm text-g-gray">
                    Select a short link above or enter a slug to view its click history, browsers, and referrers.
                </div>
            </div>
        </section>`
}

export function bindSlugReportSection(
    container: HTMLElement,
    initialSlugs: SlugSearchItem[],
    opts: SlugReportOptions,
): void {
    const input = container.querySelector<HTMLInputElement>('#slug-report-input')!
    const daysSel = container.querySelector<HTMLSelectElement>('#slug-report-days')!
    const excludeBotsCb = container.querySelector<HTMLInputElement>('#slug-report-exclude-bots')!
    const searchBtn = container.querySelector<HTMLButtonElement>('#btn-slug-report-search')!
    const listHeading = container.querySelector<HTMLElement>('#slug-list-heading')!
    const listEl = container.querySelector<HTMLElement>('#slug-report-list')!
    const detailEl = container.querySelector<HTMLElement>('#slug-report-detail')!

    let currentSlugs = initialSlugs
    let activeSlug = ''
    let activePage = 1
    let debounceTimer: number | undefined

    const refreshListHtml = (query: string) => {
        listHeading.textContent = query
            ? `Matching Short Links (${currentSlugs.length})`
            : opts.isGlobal
                ? 'Top Short Links (All Users)'
                : 'Your Top Short Links'
        listEl.innerHTML = renderSlugList(currentSlugs, activeSlug, opts.isGlobal, query)
    }

    const fetchSlugList = async (query: string) => {
        const params = new URLSearchParams({ limit: '12' })
        if (query) params.set('q', query)
        const res = await api('GET', `${opts.apiBase}/slugs?${params.toString()}`)
        if (!res.ok) return
        const json = (await res.json()) as { data?: SlugSearchItem[] }
        currentSlugs = json.data || []
        refreshListHtml(query)
    }

    const loadReport = async (slug: string, page = 1) => {
        const cleanSlug = normalizeSlugInput(slug)
        if (!cleanSlug) return
        activeSlug = cleanSlug
        activePage = page
        input.value = cleanSlug
        refreshListHtml(input.value.trim())

        detailEl.innerHTML =
            '<div class="rounded-[18px] border border-g-border bg-white p-10 flex items-center justify-center"><div class="spinner"></div></div>'

        const params = new URLSearchParams({
            days: daysSel.value,
            exclude_bots: excludeBotsCb.checked ? '1' : '0',
            page: String(page),
            per_page: '25',
        })

        try {
            const res = await api('GET', `${opts.apiBase}/slug/${encodeURIComponent(cleanSlug)}?${params.toString()}`)
            if (res.status === 404) {
                detailEl.innerHTML = `<div class="rounded-[18px] border border-g-border bg-white p-6 text-sm text-g-gray">No short link found for <span class="font-mono font-semibold text-g-black">/go/${escHtml(cleanSlug)}</span>.</div>`
                return
            }
            if (!res.ok) throw new Error(await apiError(res))
            const json = (await res.json()) as { data: SlugClickReport }
            detailEl.innerHTML = renderReportDetail(json.data, opts.isGlobal)

            const copyBtn = detailEl.querySelector<HTMLButtonElement>('#btn-copy-slug-url')
            copyBtn?.addEventListener('click', async () => {
                const url = copyBtn.dataset.url || ''
                if (!url) return
                await navigator.clipboard.writeText(url)
                copyBtn.textContent = 'Copied!'
                setTimeout(() => { copyBtn.textContent = 'Copy /go/ link' }, 1500)
            })

            detailEl.querySelector<HTMLButtonElement>('#btn-slug-page-prev')?.addEventListener('click', () => {
                if (activePage > 1) void loadReport(activeSlug, activePage - 1)
            })
            detailEl.querySelector<HTMLButtonElement>('#btn-slug-page-next')?.addEventListener('click', () => {
                void loadReport(activeSlug, activePage + 1)
            })
        } catch (err) {
            detailEl.innerHTML = `<div class="rounded-[18px] border border-red-200 bg-white p-6 text-sm text-red-600">${escHtml(err instanceof Error ? err.message : String(err))}</div>`
        }
    }

    input.addEventListener('input', () => {
        const q = normalizeSlugInput(input.value)
        window.clearTimeout(debounceTimer)
        debounceTimer = window.setTimeout(() => {
            void fetchSlugList(q)
        }, 200)
    })

    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault()
            const q = normalizeSlugInput(input.value)
            if (q) void loadReport(q, 1)
        }
    })

    searchBtn.addEventListener('click', () => {
        const q = normalizeSlugInput(input.value)
        if (q) void loadReport(q, 1)
        else if (currentSlugs[0]) void loadReport(currentSlugs[0].slug, 1)
    })

    listEl.addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-pick-slug]')
        if (btn?.dataset.pickSlug) {
            void loadReport(btn.dataset.pickSlug, 1)
        }
    })

    daysSel.addEventListener('change', () => {
        if (activeSlug) void loadReport(activeSlug, 1)
    })

    excludeBotsCb.addEventListener('change', () => {
        if (activeSlug) void loadReport(activeSlug, 1)
    })

    const initialSlugParam = new URLSearchParams(location.search).get('slug')
    if (initialSlugParam) {
        void loadReport(initialSlugParam, 1)
    }
}
