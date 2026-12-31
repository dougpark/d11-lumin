import { api, apiError } from './lib/api.ts'
import { escHtml, qs } from './lib/dom.ts'
import { applyUserToHeader, initSuiteMenu, requireUser } from './lib/session.ts'

type BucketRow = { bucket: string; count: number }
type MonthlyRow = { month: string; count: number }
type DomainRow = { domain: string; count: number }

type AnalyticsData = {
    summary?: {
        total?: number
        has_title?: number
        has_desc?: number
        has_tags?: number
        ai_processed?: number
        has_clicks?: number
        active_public?: number
        active_private?: number
        archived_count?: number
        avg_tags?: number
        oldest_at?: string | null
    }
    desc_len?: BucketRow[]
    ai_len?: BucketRow[]
    tag_count?: BucketRow[]
    hits?: BucketRow[]
    monthly?: MonthlyRow[]
    domains?: DomainRow[]
}

function pct(n: number | undefined, total: number): number {
    if (!total || !n) return 0
    return Math.round((n / total) * 100)
}

function toBucketValues(rows: BucketRow[] | undefined, buckets: string[]): number[] {
    const map: Record<string, number> = {}
    for (const r of rows || []) map[r.bucket] = r.count
    return buckets.map((b) => map[b] || 0)
}

function drawBarChart(id: string, labels: string[], values: number[], barColor: string): void {
    const canvas = qs<HTMLCanvasElement>(`#${id}`)
    const dpr = window.devicePixelRatio || 1
    const cssW = canvas.offsetWidth || 640
    const cssH = 200
    canvas.width = cssW * dpr
    canvas.height = cssH * dpr
    canvas.style.width = `${cssW}px`
    canvas.style.height = `${cssH}px`

    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.scale(dpr, dpr)

    const pad = { top: 24, right: 12, bottom: 38, left: 42 }
    const W = cssW
    const H = cssH
    const cW = W - pad.left - pad.right
    const cH = H - pad.top - pad.bottom
    const max = Math.max(...values, 1)
    const barW = cW / labels.length

    ctx.fillStyle = '#F8FAFF'
    ctx.fillRect(0, 0, W, H)
    ctx.fillStyle = '#FFFFFF'
    ctx.fillRect(pad.left, pad.top, cW, cH)

    for (let i = 0; i <= 4; i++) {
        const y = pad.top + (cH / 4) * i
        ctx.strokeStyle = '#E3E3E3'
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.moveTo(pad.left, y)
        ctx.lineTo(pad.left + cW, y)
        ctx.stroke()
        ctx.fillStyle = '#9CA3AF'
        ctx.font = '9px Inter, sans-serif'
        ctx.textAlign = 'right'
        ctx.fillText(String(Math.round((max * (4 - i)) / 4)), pad.left - 5, y + 3.5)
    }

    labels.forEach((label, i) => {
        const v = values[i] ?? 0
        const bH = (v / max) * cH
        const x = pad.left + i * barW
        const y = pad.top + cH - bH

        ctx.fillStyle = barColor
        ctx.globalAlpha = 0.85
        const gap = Math.max(2, barW * 0.12)
        ctx.fillRect(x + gap, y, barW - gap * 2, bH)
        ctx.globalAlpha = 1

        if (v > 0) {
            ctx.fillStyle = '#374151'
            ctx.font = '9px Inter, sans-serif'
            ctx.textAlign = 'center'
            ctx.fillText(String(v), x + barW / 2, y - 5)
        }

        ctx.fillStyle = '#6B7280'
        ctx.font = '9px Inter, sans-serif'
        ctx.textAlign = 'center'
        ctx.fillText(label, x + barW / 2, H - pad.bottom + 14)
    })
}

function drawLineChart(id: string, labels: string[], values: number[], lineColor: string): void {
    const canvas = qs<HTMLCanvasElement>(`#${id}`)
    const dpr = window.devicePixelRatio || 1
    const cssW = canvas.offsetWidth || 640
    const cssH = 200
    canvas.width = cssW * dpr
    canvas.height = cssH * dpr
    canvas.style.width = `${cssW}px`
    canvas.style.height = `${cssH}px`

    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.scale(dpr, dpr)

    const pad = { top: 24, right: 12, bottom: 38, left: 42 }
    const W = cssW
    const H = cssH
    const cW = W - pad.left - pad.right
    const cH = H - pad.top - pad.bottom
    const n = labels.length

    ctx.fillStyle = '#F8FAFF'
    ctx.fillRect(0, 0, W, H)

    if (n === 0) {
        ctx.fillStyle = '#9CA3AF'
        ctx.font = '11px Inter, sans-serif'
        ctx.textAlign = 'center'
        ctx.fillText('No data yet', W / 2, H / 2)
        return
    }

    const max = Math.max(...values, 1)
    ctx.fillStyle = '#FFFFFF'
    ctx.fillRect(pad.left, pad.top, cW, cH)

    for (let i = 0; i <= 4; i++) {
        const y = pad.top + (cH / 4) * i
        ctx.strokeStyle = '#E3E3E3'
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.moveTo(pad.left, y)
        ctx.lineTo(pad.left + cW, y)
        ctx.stroke()
        ctx.fillStyle = '#9CA3AF'
        ctx.font = '9px Inter, sans-serif'
        ctx.textAlign = 'right'
        ctx.fillText(String(Math.round((max * (4 - i)) / 4)), pad.left - 5, y + 3.5)
    }

    const xStep = n > 1 ? cW / (n - 1) : cW

    ctx.beginPath()
    ctx.moveTo(pad.left, pad.top + cH)
    values.forEach((v, i) => {
        ctx.lineTo(pad.left + i * xStep, pad.top + cH - (v / max) * cH)
    })
    ctx.lineTo(pad.left + (n - 1) * xStep, pad.top + cH)
    ctx.closePath()
    ctx.fillStyle = `${lineColor}22`
    ctx.fill()

    ctx.beginPath()
    values.forEach((v, i) => {
        const x = pad.left + i * xStep
        const y = pad.top + cH - (v / max) * cH
        if (i === 0) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
    })
    ctx.strokeStyle = lineColor
    ctx.lineWidth = 2
    ctx.lineJoin = 'round'
    ctx.stroke()

    values.forEach((v, i) => {
        ctx.beginPath()
        ctx.arc(pad.left + i * xStep, pad.top + cH - (v / max) * cH, 3, 0, Math.PI * 2)
        ctx.fillStyle = lineColor
        ctx.fill()
    })

    const step = Math.ceil(n / 8)
    ctx.fillStyle = '#6B7280'
    ctx.font = '8px Inter, sans-serif'
    ctx.textAlign = 'center'
    labels.forEach((label, i) => {
        if (i % step !== 0 && i !== n - 1) return
        ctx.fillText(label, pad.left + i * xStep, H - pad.bottom + 14)
    })
}

function renderAnalytics(d: AnalyticsData): void {
    const s = d.summary || {}
    const total = s.total || 0

    qs('#analytics-summary').innerHTML = [
        { label: 'Total', value: String(total) },
        { label: 'AI Enriched', value: total ? `${pct(s.ai_processed, total)}%` : '—' },
        { label: 'Avg Tags', value: String(s.avg_tags ?? 0) },
        { label: 'Oldest', value: s.oldest_at ? s.oldest_at.slice(0, 10) : '—' },
    ].map(({ label, value }) => `
        <div class="bg-white border border-g-border rounded-[14px] px-4 py-4 text-center shadow-xs">
            <p class="text-2xl font-bold text-g-blue">${escHtml(value)}</p>
            <p class="text-xs text-g-gray mt-1">${escHtml(label)}</p>
        </div>`).join('')

    const completeness = [
        { label: 'Has title', count: s.has_title },
        { label: 'Has description', count: s.has_desc },
        { label: 'Has tags', count: s.has_tags },
        { label: 'AI processed', count: s.ai_processed },
        { label: 'Has been clicked', count: s.has_clicks },
    ]
    qs('#analytics-completeness').innerHTML = completeness.map(({ label, count }) => {
        const p = total ? pct(count, total) : 0
        const color = p >= 80 ? 'bg-green-500' : p >= 40 ? 'bg-amber-400' : 'bg-red-400'
        return `
            <div>
                <div class="flex justify-between text-xs text-g-gray mb-1">
                    <span>${escHtml(label)}</span>
                    <span>${count ?? 0} / ${total} (${p}%)</span>
                </div>
                <div class="h-2 bg-[#F3F4F6] rounded-full overflow-hidden">
                    <div class="${color} h-2 rounded-full transition-all" style="width:${p}%"></div>
                </div>
            </div>`
    }).join('')

    const statuses = [
        { label: 'Active Private', count: s.active_private ?? 0, cls: 'bg-blue-50 text-g-blue border-blue-200' },
        { label: 'Active Public', count: s.active_public ?? 0, cls: 'bg-green-50 text-green-600 border-green-200' },
        { label: 'Archived', count: s.archived_count ?? 0, cls: 'bg-gray-100 text-g-gray border-gray-200' },
    ]
    qs('#analytics-status').innerHTML = statuses.map(({ label, count, cls }) =>
        `<div class="${cls} border rounded-full px-5 py-2 text-sm font-semibold">${escHtml(label)}: ${count}</div>`,
    ).join('')

    const BUCKETS = ['empty', '1-25', '26-50', '51-100', '101-200', '201-500', '500+']
    drawBarChart('chart-desc-len', BUCKETS, toBucketValues(d.desc_len, BUCKETS), '#4285F4')
    drawBarChart('chart-ai-len', BUCKETS, toBucketValues(d.ai_len, BUCKETS), '#34A853')

    const TAG_BUCKETS = ['0', '1', '2', '3', '4', '5+']
    drawBarChart('chart-tag-count', TAG_BUCKETS, toBucketValues(d.tag_count, TAG_BUCKETS), '#FBBC04')

    const HIT_BUCKETS = ['0', '1-5', '6-20', '21-100', '100+']
    drawBarChart('chart-hits', HIT_BUCKETS, toBucketValues(d.hits, HIT_BUCKETS), '#EA4335')

    const monthly = d.monthly || []
    drawLineChart('chart-monthly', monthly.map((r) => r.month), monthly.map((r) => r.count), '#4285F4')

    const domains = d.domains || []
    const maxD = domains.length ? domains[0]!.count : 1
    qs('#analytics-domains').innerHTML = domains.length
        ? domains.map(({ domain, count }) => {
            const w = Math.round((count / maxD) * 100)
            return `
                <div class="flex items-center gap-3 text-sm">
                    <span class="text-g-gray w-36 sm:w-44 truncate flex-shrink-0 text-right text-xs font-mono">${escHtml(domain || '?')}</span>
                    <div class="flex-1 h-2 bg-[#F3F4F6] rounded-full overflow-hidden">
                        <div class="bg-g-blue h-2 rounded-full" style="width:${w}%"></div>
                    </div>
                    <span class="text-xs text-g-gray w-8 text-right tabular-nums">${count}</span>
                </div>`
        }).join('')
        : '<p class="text-xs text-g-gray">No data.</p>'
}

async function boot(): Promise<void> {
    initSuiteMenu('analytics')
    const user = await requireUser()
    if (!user) return

    applyUserToHeader(user)
    const label = user.slug_prefix ? `@${user.slug_prefix}` : (user.full_name || 'your account')
    qs('#analytics-user-scope').textContent = `Showing bookmark stats for ${label} only.`

    try {
        const res = await api('GET', '/api/bookmarks/analytics')
        if (!res.ok) throw new Error(await apiError(res))
        const data = (await res.json()) as AnalyticsData
        qs('#loading').classList.add('hidden')
        qs('#content').classList.remove('hidden')
        renderAnalytics(data)
    } catch (e) {
        qs('#loading').classList.add('hidden')
        qs('#error-msg').textContent = e instanceof Error ? e.message : String(e)
        qs('#error-state').classList.remove('hidden')
    }
}

void boot()
