import Chart, { type ChartConfiguration } from 'chart.js/auto'
import { api } from './lib/api.ts'
import { escHtml, qs } from './lib/dom.ts'
import { requireUser } from './lib/session.ts'

type ReportProfile = {
    full_name?: string
    birthday?: string
    gender?: string
    emergency_contact?: string
    height_inches?: number | null
    target_weight?: number | null
    target_bmi?: number | null
}

type ReportEntry = {
    timestamp: string
    weight: number | null
    glucose_level: number | null
    blood_pressure: string | null
    heart_rate: number | null
    calculated_bmi: number | null
    note?: string | null
}

type Point = { timestamp: string; value: number }
type BpPoint = { timestamp: string; systolic: number; diastolic: number }

type ReportResponse = {
    profile?: ReportProfile
    entries?: ReportEntry[]
    series?: {
        weight?: Point[]
        glucose_level?: Point[]
        heart_rate?: Point[]
        blood_pressure?: BpPoint[]
    }
}

function formatDate(value?: string | null): string {
    if (!value) return '—'
    const d = new Date(value)
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString()
}

function formatDateTime(value: string): string {
    const d = new Date(value)
    if (Number.isNaN(d.getTime())) return value
    return d.toLocaleString([], { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function fillProfile(profile?: ReportProfile): void {
    const p = profile || {}
    qs('#rp-full-name').textContent = p.full_name || '—'
    qs('#rp-birthday').textContent = p.birthday ? formatDate(p.birthday) : '—'
    qs('#rp-gender').textContent = p.gender || '—'
    qs('#rp-emergency-contact').textContent = p.emergency_contact || '—'
    qs('#rp-height').textContent = p.height_inches ? `${p.height_inches} in` : '—'
    qs('#rp-target-weight').textContent = p.target_weight ? `${p.target_weight} lbs` : '—'
    qs('#rp-target-bmi').textContent = p.target_bmi !== null && p.target_bmi !== undefined ? String(p.target_bmi) : '—'
}

function renderTable(entries: ReportEntry[]): void {
    const body = qs('#report-table-body')
    const empty = qs('#report-table-empty')
    if (!entries.length) {
        body.innerHTML = ''
        empty.classList.remove('hidden')
        return
    }
    empty.classList.add('hidden')
    body.innerHTML = entries.map((entry) => `
        <tr>
            <td class="py-2 pr-3 align-top">${escHtml(formatDateTime(entry.timestamp))}</td>
            <td class="py-2 pr-3 align-top">${entry.weight !== null ? escHtml(entry.weight) : '—'}</td>
            <td class="py-2 pr-3 align-top">${entry.glucose_level !== null ? escHtml(entry.glucose_level) : '—'}</td>
            <td class="py-2 pr-3 align-top">${entry.blood_pressure ? escHtml(entry.blood_pressure) : '—'}</td>
            <td class="py-2 pr-3 align-top">${entry.heart_rate !== null ? escHtml(entry.heart_rate) : '—'}</td>
            <td class="py-2 pr-3 align-top">${entry.calculated_bmi !== null ? escHtml(entry.calculated_bmi) : '—'}</td>
        </tr>
        <tr class="border-b border-g-border/60">
            <td colspan="6" class="pb-2 pr-3 text-xs text-g-gray whitespace-pre-line">${entry.note ? escHtml(entry.note) : ''}</td>
        </tr>`).join('')
}

function lineConfig(labels: string[], values: number[], color: string, label: string): ChartConfiguration<'line'> {
    return {
        type: 'line',
        data: {
            labels,
            datasets: [{
                label,
                data: values,
                borderColor: color,
                backgroundColor: `${color}22`,
                pointRadius: 2,
                tension: 0.25,
                fill: true,
            }],
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            plugins: { legend: { display: false } },
            scales: {
                x: { ticks: { maxTicksLimit: 5, color: '#6B7280' }, grid: { color: '#F0F2F5' } },
                y: { ticks: { color: '#6B7280' }, grid: { color: '#F0F2F5' }, beginAtZero: false },
            },
        },
    }
}

function renderCharts(series?: ReportResponse['series']): void {
    const s = series || {}
    const weight = s.weight || []
    const glucose = s.glucose_level || []
    const heart = s.heart_rate || []
    const bp = s.blood_pressure || []

    new Chart(qs<HTMLCanvasElement>('#chart-weight'), lineConfig(weight.map((p) => formatDate(p.timestamp)), weight.map((p) => p.value), '#4285F4', 'Weight'))
    new Chart(qs<HTMLCanvasElement>('#chart-glucose'), lineConfig(glucose.map((p) => formatDate(p.timestamp)), glucose.map((p) => p.value), '#EA4335', 'Glucose'))
    new Chart(qs<HTMLCanvasElement>('#chart-heart'), lineConfig(heart.map((p) => formatDate(p.timestamp)), heart.map((p) => p.value), '#34A853', 'Heart Rate'))

    new Chart(qs<HTMLCanvasElement>('#chart-bp'), {
        type: 'line',
        data: {
            labels: bp.map((p) => formatDate(p.timestamp)),
            datasets: [
                { label: 'Systolic', data: bp.map((p) => p.systolic), borderColor: '#FBBC04', backgroundColor: '#FBBC0422', pointRadius: 2, tension: 0.25, fill: false },
                { label: 'Diastolic', data: bp.map((p) => p.diastolic), borderColor: '#4285F4', backgroundColor: '#4285F422', pointRadius: 2, tension: 0.25, fill: false },
            ],
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            plugins: { legend: { display: true, position: 'bottom', labels: { boxWidth: 10 } } },
            scales: {
                x: { ticks: { maxTicksLimit: 5, color: '#6B7280' }, grid: { color: '#F0F2F5' } },
                y: { ticks: { color: '#6B7280' }, grid: { color: '#F0F2F5' }, beginAtZero: false },
            },
        },
    })
}

async function boot(): Promise<void> {
    const user = await requireUser()
    if (!user) return

    const params = new URLSearchParams(location.search)
    const since = params.get('since') || ''
    const before = params.get('before') || ''
    const query = new URLSearchParams()
    if (since) query.set('since', since)
    if (before) query.set('before', before)

    try {
        const res = await api('GET', `/api/health/report${query.toString() ? `?${query.toString()}` : ''}`)
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const data = (await res.json()) as ReportResponse

        qs('#report-generated').textContent = `Generated: ${formatDate(new Date().toISOString())}`
        qs('#report-range').textContent = `Date Range: ${since ? formatDate(since) : 'All time'} - ${before ? formatDate(before) : 'Present'}`

        fillProfile(data.profile)
        renderTable(data.entries || [])
        renderCharts(data.series)

        qs('#loading').classList.add('hidden')
        qs('#content').classList.remove('hidden')
    } catch (err) {
        qs('#loading').classList.add('hidden')
        qs('#error-state').classList.remove('hidden')
        qs('#error-msg').textContent = err instanceof Error ? err.message : 'Unknown error'
    }
}

qs('#btn-print').addEventListener('click', () => {
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    setTimeout(() => window.print(), 50)
})

void boot()
