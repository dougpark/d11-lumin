import { api, apiError } from './lib/api.ts'
import { escHtml, qs } from './lib/dom.ts'
import { applyUserToHeader, initSuiteMenu, requireUser, type CurrentUser } from './lib/session.ts'
import {
    bindSlugReportSection,
    loadSlugReportInitial,
    renderSlugReportSection,
    type SlugSearchItem,
} from './lib/slugReport.ts'

// ── Types ─────────────────────────────────────────────────────────────────────

type ExtendedUser = CurrentUser & {
    email?: string | null
    created_at?: string | null
}

type ApiTokenItem = {
    id: number
    name: string
    scopes: string[]
    last_used_at: string | null
    expires_at: string | null
    created_at: string
}

type SharedTagItem = {
    tag: string
    view_count: number
    created_at: string
    url: string
}

type HealthProfile = {
    full_name?: string
    birthday?: string
    gender?: string
    emergency_contact?: string
    medications?: string
    height_inches?: number | null
    target_weight?: number | null
    target_bmi?: number | null
    health_history?: string
    vaccinations?: string
    allergies?: string
    blood_type?: string
    primary_care_physician?: string
    notes?: string
}

type SectionDef = {
    id: string
    label: string
    group: string
    subtitle: string
    appId?: string
    load: () => Promise<unknown>
    render: (data: unknown) => string
    bind?: (data: unknown) => void
}

type SuiteMenuExt = {
    getItems?: () => Array<{ key: string; label: string; href: string }>
}

// ── State ─────────────────────────────────────────────────────────────────────

const GENDER_OPTIONS = ['', 'Male', 'Female']
const BLOOD_TYPE_OPTIONS = ['', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-']

const state = {
    user: null as ExtendedUser | null,
    sections: [] as SectionDef[],
    activeSectionId: 'profile',
    revealedToken: '',
}

const el = <T extends HTMLElement>(sel: string) => qs(sel) as T

function readJsonObj(val: unknown): Record<string, unknown> {
    return val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : {}
}

function setInlineStatus(sel: string, text: string, tone: 'muted' | 'ok' | 'error' = 'muted'): void {
    const node = document.querySelector<HTMLElement>(sel)
    if (!node) return
    node.textContent = text
    node.className = 'text-xs ' + (
        tone === 'error' ? 'text-red-500 font-medium'
            : tone === 'ok' ? 'text-green-700 font-medium'
                : 'text-g-gray'
    )
}

function openMobileNav(open: boolean): void {
    el('#settings-nav-pane').classList.toggle('-translate-x-full', !open)
    el('#settings-nav-pane').classList.toggle('translate-x-0', open)
    el('#nav-scrim').classList.toggle('hidden', !open)
}

// ── API Helpers ───────────────────────────────────────────────────────────────

async function loadScopedSettings(appId: string): Promise<Record<string, unknown>> {
    const res = await api('GET', `/api/v1/settings/${encodeURIComponent(appId)}`)
    if (!res.ok) throw new Error(await apiError(res))
    const json = (await res.json()) as { settings?: Record<string, unknown> }
    return readJsonObj(json.settings)
}

async function saveScopedSettings(appId: string, settings: Record<string, unknown>): Promise<void> {
    const res = await api('PUT', `/api/v1/settings/${encodeURIComponent(appId)}`, { settings })
    if (!res.ok) throw new Error(await apiError(res))
}

function expiryToIso(val: string): string | undefined {
    if (!val) return undefined
    const d = new Date()
    if (val === '30d') d.setDate(d.getDate() + 30)
    else if (val === '90d') d.setDate(d.getDate() + 90)
    else if (val === '1y') d.setFullYear(d.getFullYear() + 1)
    else return undefined
    return d.toISOString()
}

// ── Section Renderers ─────────────────────────────────────────────────────────

function renderProfile(): string {
    const u = state.user!
    const displayName = u.full_name || u.slug_prefix || 'User'
    const handle = u.slug_prefix ? `@${u.slug_prefix}` : '—'
    const email = u.email || '—'
    return `
        <section class="space-y-5">
            <div class="grid gap-4 md:grid-cols-[1.2fr_0.8fr]">
                <div class="rounded-[18px] border border-g-border bg-white p-5">
                    <p class="text-xs uppercase tracking-[0.22em] text-g-gray">Account</p>
                    <h3 class="mt-1 text-xl font-semibold text-g-black">${escHtml(displayName)}</h3>
                    <dl class="mt-4 grid gap-3 text-sm sm:grid-cols-2">
                        <div><dt class="text-g-gray text-xs">Handle</dt><dd class="font-medium text-g-black">${escHtml(handle)}</dd></div>
                        <div><dt class="text-g-gray text-xs">Email</dt><dd class="font-medium text-g-black truncate">${escHtml(email)}</dd></div>
                        <div><dt class="text-g-gray text-xs">Short links</dt><dd class="font-mono text-xs text-g-blue">d11.me/go/…</dd></div>
                        <div><dt class="text-g-gray text-xs">Role</dt><dd class="font-medium text-g-black">${u.is_admin === 1 ? 'Admin' : 'Member'}</dd></div>
                    </dl>
                </div>
                <div class="rounded-[18px] border border-g-border bg-white p-5">
                    <p class="text-xs uppercase tracking-[0.22em] text-g-gray">Actions</p>
                    <div class="mt-4 flex flex-wrap gap-2">
                        <button id="btn-sign-out" type="button"
                            class="rounded-full border border-red-200 px-4 py-2 text-xs font-semibold text-red-500 hover:bg-red-50 transition-colors">
                            Sign Out
                        </button>
                    </div>
                    <p id="profile-status" class="mt-3 text-xs text-g-gray"></p>
                </div>
            </div>

            <div class="rounded-[18px] border border-g-border bg-white p-5">
                <p class="text-xs uppercase tracking-[0.22em] text-g-gray">Security</p>
                <h3 class="mt-1 text-base font-semibold text-g-black">Active sessions</h3>
                <p class="mt-2 text-sm text-g-gray">You sign in with a one-time email link or 6-digit code. Sessions stay active for 30 days with rolling renewal.</p>
                <div class="mt-4">
                    <button id="btn-sign-out-all" type="button"
                        class="rounded-full border border-red-200 px-4 py-2 text-xs font-semibold text-red-500 hover:bg-red-50 transition-colors">
                        Sign out all devices
                    </button>
                </div>
            </div>
        </section>`
}

function renderApiTokens(tokens: ApiTokenItem[]): string {
    return `
        <section class="space-y-5">
            ${state.revealedToken ? `
                <div class="rounded-[18px] border border-green-200 bg-green-50 p-5 space-y-2.5">
                    <p class="text-xs font-semibold text-green-800">Save this token now — it won't be shown again.</p>
                    <code class="block break-all text-xs bg-white border border-green-200 rounded-[10px] p-3 text-green-900">${escHtml(state.revealedToken)}</code>
                    <div class="flex gap-2">
                        <button id="btn-copy-revealed" type="button" class="text-xs font-medium bg-white border border-green-300 text-green-800 px-3.5 py-1.5 rounded-full hover:bg-green-100">Copy token</button>
                        <button id="btn-dismiss-revealed" type="button" class="text-xs font-medium bg-green-700 text-white px-3.5 py-1.5 rounded-full hover:bg-green-800">Done</button>
                    </div>
                </div>` : ''}

            <div class="rounded-[18px] border border-g-border bg-white p-5 space-y-4">
                <div>
                    <p class="text-xs uppercase tracking-[0.22em] text-g-gray">New Token</p>
                    <h3 class="mt-1 text-base font-semibold text-g-black">Create API Token</h3>
                </div>
                <div class="grid sm:grid-cols-2 gap-3">
                    <input id="tok-name" type="text" placeholder="Token name (e.g. CLI, MCP)"
                        class="border border-g-border rounded-[10px] px-3 py-2 text-sm focus:outline-none focus:border-g-blue">
                    <select id="tok-expiry" class="border border-g-border rounded-[10px] px-3 py-2 text-sm focus:outline-none focus:border-g-blue">
                        <option value="">No expiration</option>
                        <option value="30d">30 days</option>
                        <option value="90d">90 days</option>
                        <option value="1y">1 year</option>
                    </select>
                </div>
                <div class="flex flex-wrap gap-3 text-xs text-g-black">
                    <label class="inline-flex items-center gap-1.5"><input type="checkbox" class="tok-scope" value="posts:read" checked> posts:read</label>
                    <label class="inline-flex items-center gap-1.5"><input type="checkbox" class="tok-scope" value="posts:write"> posts:write</label>
                    <label class="inline-flex items-center gap-1.5"><input type="checkbox" class="tok-scope" value="tags:read" checked> tags:read</label>
                    <label class="inline-flex items-center gap-1.5"><input type="checkbox" class="tok-scope" value="rss:read"> rss:read</label>
                </div>
                <div class="flex items-center gap-3">
                    <button id="btn-create-token" type="button"
                        class="bg-g-blue hover:bg-blue-600 text-white text-xs font-semibold px-4 py-2 rounded-full transition-colors">Create token</button>
                    <span id="tok-status" class="text-xs text-g-gray"></span>
                </div>
            </div>

            <div class="rounded-[18px] border border-g-border bg-white p-5 space-y-3">
                <p class="text-xs uppercase tracking-[0.22em] text-g-gray">Active Tokens (${tokens.length})</p>
                ${tokens.length ? tokens.map((t) => `
                    <div class="bg-[#FAFAFA] border border-g-border/80 rounded-[12px] p-3.5 space-y-2">
                        <div class="flex items-start justify-between gap-2">
                            <span class="text-sm font-semibold text-g-black">${escHtml(t.name)}</span>
                            <div class="flex gap-2.5 text-xs flex-shrink-0">
                                <button type="button" data-rotate-tok="${t.id}" class="text-g-blue hover:underline">Rotate</button>
                                <button type="button" data-revoke-tok="${t.id}" class="text-red-500 hover:underline">Revoke</button>
                            </div>
                        </div>
                        <div class="flex flex-wrap gap-1">${(t.scopes || []).map((s) => `<span class="text-[10px] font-mono bg-white border border-g-border px-2 py-0.5 rounded-full text-g-gray">${escHtml(s)}</span>`).join('')}</div>
                        <div class="text-[11px] text-g-gray flex flex-wrap gap-x-4">
                            <span>Last used: ${t.last_used_at ? escHtml(new Date(t.last_used_at).toLocaleDateString()) : 'never'}</span>
                            <span>Expires: ${t.expires_at ? escHtml(new Date(t.expires_at).toLocaleDateString()) : 'never'}</span>
                        </div>
                    </div>`).join('') : '<p class="text-sm text-g-gray">No API tokens yet.</p>'}
            </div>
        </section>`
}

function renderSharedTags(tags: SharedTagItem[]): string {
    return `
        <section class="rounded-[18px] border border-g-border bg-white p-5 space-y-3">
            <p class="text-xs uppercase tracking-[0.22em] text-g-gray">Shared Tags (${tags.length})</p>
            ${tags.length ? tags.map((s) => `
                <div class="bg-[#FAFAFA] border border-g-border/80 rounded-[12px] p-3.5 flex flex-wrap items-center justify-between gap-3">
                    <div class="min-w-0">
                        <p class="text-sm font-semibold text-g-black">#${escHtml(s.tag)}</p>
                        <a href="${escHtml(s.url)}" target="_blank" rel="noopener noreferrer"
                            class="text-xs font-mono text-g-blue hover:underline break-all">${escHtml(s.url)}</a>
                        <p class="text-[11px] text-g-gray mt-0.5">${s.view_count} view${s.view_count === 1 ? '' : 's'}</p>
                    </div>
                    <button type="button" data-unshare-tag="${escHtml(s.tag)}"
                        class="text-xs font-medium border border-red-200 text-red-500 hover:bg-red-50 px-3 py-1.5 rounded-full flex-shrink-0">
                        Stop sharing
                    </button>
                </div>`).join('') : '<p class="text-sm text-g-gray">No shared tags yet. Select a tag on Bookmarks and click Share Tag.</p>'}
        </section>`
}

function renderNotifications(settings: Record<string, unknown>): string {
    const notif = readJsonObj(settings.notifications)
    const apiKey = typeof notif.brrr_api_key === 'string' ? notif.brrr_api_key : ''
    return `
        <section class="rounded-[18px] border border-g-border bg-white p-5 space-y-4">
            <div>
                <p class="text-xs uppercase tracking-[0.22em] text-g-gray">Notifications</p>
                <h3 class="mt-1 text-base font-semibold text-g-black">brrr notifications API key</h3>
                <p class="mt-1 text-sm text-g-gray">Stored in <span class="font-mono text-xs text-g-black">user_settings.system</span>.</p>
            </div>
            <div class="max-w-xl">
                <label class="block text-xs font-semibold uppercase tracking-wide text-g-gray mb-1.5">API Key</label>
                <input id="sys-brrr-key" type="password" value="${escHtml(apiKey)}" placeholder="Enter brrr notifications API key"
                    class="w-full border border-g-border rounded-[10px] px-3 py-2 text-sm focus:outline-none focus:border-g-blue">
            </div>
            <div class="flex items-center gap-2 flex-wrap">
                <button id="btn-save-notif" type="button"
                    class="bg-g-blue hover:bg-blue-600 text-white text-xs font-semibold px-4 py-2 rounded-full">Save notifications</button>
                <button id="btn-test-notif" type="button"
                    class="bg-white border border-g-border hover:border-g-blue text-g-black text-xs font-medium px-4 py-2 rounded-full">Send test</button>
                <span id="notif-status" class="text-xs text-g-gray"></span>
            </div>
        </section>`
}

function renderHomepage(settings: Record<string, unknown>): string {
    const url = typeof settings.homepage_url === 'string' ? settings.homepage_url : ''
    return `
        <section class="rounded-[18px] border border-g-border bg-white p-5 space-y-4">
            <div>
                <p class="text-xs uppercase tracking-[0.22em] text-g-gray">Homepage</p>
                <h3 class="mt-1 text-base font-semibold text-g-black">Browser homepage URL</h3>
                <p class="mt-1 text-sm text-g-gray">Point your browser's homepage to <span class="font-mono text-xs text-g-black">/homepage</span> to redirect here (leave blank for <span class="font-mono text-xs">/n</span>).</p>
            </div>
            <div class="max-w-xl">
                <label class="block text-xs font-semibold uppercase tracking-wide text-g-gray mb-1.5">Homepage URL</label>
                <input id="sys-homepage-url" type="url" value="${escHtml(url)}" placeholder="https://d11.me/e/homepage"
                    class="w-full border border-g-border rounded-[10px] px-3 py-2 text-sm focus:outline-none focus:border-g-blue">
            </div>
            <div class="flex items-center gap-2">
                <button id="btn-save-homepage" type="button"
                    class="bg-g-blue hover:bg-blue-600 text-white text-xs font-semibold px-4 py-2 rounded-full">Save homepage</button>
                <span id="homepage-status" class="text-xs text-g-gray"></span>
            </div>
        </section>`
}

function renderHealthProfile(p: HealthProfile): string {
    const inp = (id: string, label: string, val: string | number | null | undefined, type = 'text') => `
        <label class="block">
            <span class="text-xs font-semibold uppercase tracking-wide text-g-gray">${escHtml(label)}</span>
            <input id="${id}" type="${type}" ${type === 'number' ? 'step="any"' : ''} value="${val === null || val === undefined ? '' : escHtml(val)}"
                class="mt-1.5 w-full border border-g-border rounded-[10px] px-3 py-2 text-sm focus:outline-none focus:border-g-blue">
        </label>`
    const sel = (id: string, label: string, val: string, opts: string[]) => `
        <label class="block">
            <span class="text-xs font-semibold uppercase tracking-wide text-g-gray">${escHtml(label)}</span>
            <select id="${id}" class="mt-1.5 w-full border border-g-border rounded-[10px] px-3 py-2 text-sm focus:outline-none focus:border-g-blue">
                ${opts.map((o) => `<option value="${escHtml(o)}" ${o === val ? 'selected' : ''}>${o || '—'}</option>`).join('')}
            </select>
        </label>`
    const ta = (id: string, label: string, val: string | undefined, rows = 3) => `
        <label class="block">
            <span class="text-xs font-semibold uppercase tracking-wide text-g-gray">${escHtml(label)}</span>
            <textarea id="${id}" rows="${rows}" class="mt-1.5 w-full border border-g-border rounded-[10px] px-3 py-2 text-sm focus:outline-none focus:border-g-blue">${escHtml(val || '')}</textarea>
        </label>`

    return `
        <section class="rounded-[18px] border border-g-border bg-white p-5 space-y-4">
            <div>
                <p class="text-xs uppercase tracking-[0.22em] text-g-gray">Health</p>
                <h3 class="mt-1 text-base font-semibold text-g-black">Health details</h3>
                <p class="mt-1 text-sm text-g-gray">Shown on the Health page. Only you can see this information.</p>
            </div>
            <div class="grid gap-4 sm:grid-cols-2">
                ${inp('hp-full-name', 'Full Name', p.full_name)}
                ${inp('hp-birthday', 'Birthday', p.birthday, 'date')}
                ${sel('hp-gender', 'Gender', p.gender || '', GENDER_OPTIONS)}
                ${sel('hp-blood-type', 'Blood Type', p.blood_type || '', BLOOD_TYPE_OPTIONS)}
                ${inp('hp-height-inches', 'Height (inches)', p.height_inches, 'number')}
                ${inp('hp-target-weight', 'Target Weight', p.target_weight, 'number')}
                ${inp('hp-target-bmi', 'Target BMI', p.target_bmi, 'number')}
                ${inp('hp-pcp', 'Primary Care Physician', p.primary_care_physician)}
            </div>
            <div class="grid gap-4">
                ${ta('hp-emergency-contact', 'Emergency Contact', p.emergency_contact, 3)}
                ${ta('hp-medications', 'Medications', p.medications, 4)}
                ${ta('hp-allergies', 'Allergies', p.allergies, 4)}
                ${ta('hp-health-history', 'Health History', p.health_history, 4)}
                ${ta('hp-vaccinations', 'Vaccinations', p.vaccinations, 4)}
                ${ta('hp-notes', 'Notes', p.notes, 4)}
            </div>
            <div class="flex items-center gap-2">
                <button id="btn-save-hp" type="button"
                    class="bg-g-blue hover:bg-blue-600 text-white text-xs font-semibold px-4 py-2 rounded-full">Save health details</button>
                <span id="hp-status" class="text-xs text-g-gray"></span>
            </div>
        </section>`
}

function renderGenericApp(sec: SectionDef, settings: Record<string, unknown>): string {
    return `
        <section class="rounded-[18px] border border-g-border bg-white p-5 space-y-4">
            <div>
                <p class="text-xs uppercase tracking-[0.22em] text-g-gray">Preferences</p>
                <h3 class="mt-1 text-base font-semibold text-g-black">${escHtml(sec.label)}</h3>
                <p class="mt-1 text-sm text-g-gray">Stored in <span class="font-mono text-xs text-g-black">user_settings.${escHtml(sec.appId)}</span>.</p>
            </div>
            <textarea id="generic-json" rows="10"
                class="w-full border border-g-border rounded-[12px] p-3 font-mono text-xs focus:outline-none focus:border-g-blue">${escHtml(JSON.stringify(settings, null, 2))}</textarea>
            <div class="flex items-center gap-2">
                <button id="btn-save-generic" type="button"
                    class="bg-g-blue hover:bg-blue-600 text-white text-xs font-semibold px-4 py-2 rounded-full">Save settings</button>
                <span id="generic-status" class="text-xs text-g-gray"></span>
            </div>
        </section>`
}

// ── Section Registry ──────────────────────────────────────────────────────────

function buildSections(): SectionDef[] {
    const sections: SectionDef[] = [
        {
            id: 'profile',
            label: 'Profile',
            group: 'Account',
            subtitle: 'Account identity and active sessions.',
            load: async () => state.user,
            render: () => renderProfile(),
            bind: () => {
                el('#btn-sign-out').addEventListener('click', async () => {
                    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => null)
                    location.href = '/landing'
                })
                el('#btn-sign-out-all').addEventListener('click', async () => {
                    if (!confirm('Sign out all devices (including this one)?')) return
                    const res = await api('POST', '/api/auth/logout-all')
                    if (!res.ok) { setInlineStatus('#profile-status', await apiError(res), 'error'); return }
                    location.href = '/login'
                })
            },
        },
        {
            id: 'api-tokens',
            label: 'API Tokens',
            group: 'Account',
            subtitle: 'Create, rotate, and revoke personal API tokens.',
            load: async () => {
                const res = await api('GET', '/api/v1/tokens')
                if (!res.ok) throw new Error(await apiError(res))
                const json = (await res.json()) as { data?: ApiTokenItem[] }
                return json.data || []
            },
            render: (data) => renderApiTokens(data as ApiTokenItem[]),
            bind: () => {
                document.querySelector('#btn-copy-revealed')?.addEventListener('click', async () => {
                    await navigator.clipboard.writeText(state.revealedToken)
                    setInlineStatus('#tok-status', 'Copied!', 'ok')
                })
                document.querySelector('#btn-dismiss-revealed')?.addEventListener('click', () => {
                    state.revealedToken = ''
                    void activateSection('api-tokens', false)
                })
                el('#btn-create-token').addEventListener('click', async () => {
                    const name = el<HTMLInputElement>('#tok-name').value.trim()
                    if (!name) { setInlineStatus('#tok-status', 'Enter a token name.', 'error'); return }
                    const scopes = Array.from(document.querySelectorAll<HTMLInputElement>('.tok-scope:checked')).map((c) => c.value)
                    const expires_at = expiryToIso(el<HTMLSelectElement>('#tok-expiry').value)
                    const res = await api('POST', '/api/v1/tokens', { name, scopes, ...(expires_at ? { expires_at } : {}) })
                    if (!res.ok) { setInlineStatus('#tok-status', await apiError(res), 'error'); return }
                    const json = (await res.json()) as { token?: string }
                    state.revealedToken = json.token || ''
                    await activateSection('api-tokens', false)
                })
                el('#section-content').querySelectorAll<HTMLButtonElement>('[data-rotate-tok]').forEach((btn) => {
                    btn.addEventListener('click', async () => {
                        const res = await api('POST', `/api/v1/tokens/${btn.dataset.rotateTok}/rotate`, {})
                        if (!res.ok) { alert(await apiError(res)); return }
                        const json = (await res.json()) as { token?: string }
                        state.revealedToken = json.token || ''
                        await activateSection('api-tokens', false)
                    })
                })
                el('#section-content').querySelectorAll<HTMLButtonElement>('[data-revoke-tok]').forEach((btn) => {
                    btn.addEventListener('click', async () => {
                        if (!confirm('Revoke this API token?')) return
                        const res = await api('DELETE', `/api/v1/tokens/${btn.dataset.revokeTok}`)
                        if (!res.ok) { alert(await apiError(res)); return }
                        await activateSection('api-tokens', false)
                    })
                })
            },
        },
        {
            id: 'shared-tags',
            label: 'Shared Tags',
            group: 'Account',
            subtitle: 'Manage public read-only bookmark tag pages.',
            load: async () => {
                const res = await api('GET', '/api/bookmarks/share-tag')
                if (!res.ok) throw new Error(await apiError(res))
                const json = (await res.json()) as { data?: SharedTagItem[] }
                return json.data || []
            },
            render: (data) => renderSharedTags(data as SharedTagItem[]),
            bind: () => {
                el('#section-content').querySelectorAll<HTMLButtonElement>('[data-unshare-tag]').forEach((btn) => {
                    btn.addEventListener('click', async () => {
                        const tag = btn.dataset.unshareTag!
                        if (!confirm(`Stop sharing #${tag}?`)) return
                        const res = await api('DELETE', `/api/bookmarks/share-tag/${encodeURIComponent(tag)}`)
                        if (!res.ok) { alert(await apiError(res)); return }
                        await activateSection('shared-tags', false)
                    })
                })
            },
        },
        {
            id: 'reports',
            label: 'Link Usage',
            group: 'Reports',
            subtitle: 'Search your /go/ short links to inspect click dates, browsers, devices, and referrers.',
            load: () => loadSlugReportInitial('/api/bookmarks/reports'),
            render: (data) => renderSlugReportSection(data as SlugSearchItem[], { isGlobal: false }),
            bind: (data) => {
                bindSlugReportSection(el('#section-content'), data as SlugSearchItem[], {
                    apiBase: '/api/bookmarks/reports',
                    isGlobal: false,
                })
            },
        },
        {
            id: 'system-notifications',
            label: 'Notifications',
            group: 'System',
            subtitle: 'Configure system notification keys.',
            appId: 'system',
            load: () => loadScopedSettings('system'),
            render: (data) => renderNotifications(data as Record<string, unknown>),
            bind: (data) => {
                const settings = data as Record<string, unknown>
                el('#btn-save-notif').addEventListener('click', async () => {
                    setInlineStatus('#notif-status', 'Saving…')
                    try {
                        await saveScopedSettings('system', {
                            ...settings,
                            notifications: {
                                ...readJsonObj(settings.notifications),
                                brrr_api_key: el<HTMLInputElement>('#sys-brrr-key').value.trim(),
                            },
                        })
                        setInlineStatus('#notif-status', 'Saved.', 'ok')
                    } catch (e) {
                        setInlineStatus('#notif-status', e instanceof Error ? e.message : 'Failed', 'error')
                    }
                })
                el('#btn-test-notif').addEventListener('click', async () => {
                    setInlineStatus('#notif-status', 'Sending…')
                    const res = await fetch('/api/notifications/test', { method: 'POST' })
                    if (res.ok) setInlineStatus('#notif-status', 'Test notification sent!', 'ok')
                    else setInlineStatus('#notif-status', await apiError(res), 'error')
                })
            },
        },
        {
            id: 'system-homepage',
            label: 'Homepage',
            group: 'System',
            subtitle: 'Set the URL /homepage redirects to.',
            appId: 'system',
            load: () => loadScopedSettings('system'),
            render: (data) => renderHomepage(data as Record<string, unknown>),
            bind: (data) => {
                const settings = data as Record<string, unknown>
                el('#btn-save-homepage').addEventListener('click', async () => {
                    const url = el<HTMLInputElement>('#sys-homepage-url').value.trim()
                    if (url) {
                        try { new URL(url) } catch { setInlineStatus('#homepage-status', 'Enter a valid URL.', 'error'); return }
                    }
                    setInlineStatus('#homepage-status', 'Saving…')
                    try {
                        await saveScopedSettings('system', { ...settings, homepage_url: url })
                        setInlineStatus('#homepage-status', 'Saved.', 'ok')
                    } catch (e) {
                        setInlineStatus('#homepage-status', e instanceof Error ? e.message : 'Failed', 'error')
                    }
                })
            },
        },
        {
            id: 'health-profile',
            label: 'Health',
            group: 'Preferences',
            subtitle: 'Personal health details used across the Health page.',
            load: async () => {
                const res = await api('GET', '/api/health/profile')
                if (!res.ok) throw new Error(await apiError(res))
                const json = (await res.json()) as { data?: HealthProfile }
                return json.data || {}
            },
            render: (data) => renderHealthProfile(data as HealthProfile),
            bind: () => {
                el('#btn-save-hp').addEventListener('click', async () => {
                    setInlineStatus('#hp-status', 'Saving…')
                    const numOrNull = (sel: string) => {
                        const v = el<HTMLInputElement>(sel).value
                        return v === '' ? null : Number(v)
                    }
                    const payload: HealthProfile = {
                        full_name: el<HTMLInputElement>('#hp-full-name').value.trim(),
                        birthday: el<HTMLInputElement>('#hp-birthday').value,
                        gender: el<HTMLSelectElement>('#hp-gender').value,
                        blood_type: el<HTMLSelectElement>('#hp-blood-type').value,
                        height_inches: numOrNull('#hp-height-inches'),
                        target_weight: numOrNull('#hp-target-weight'),
                        target_bmi: numOrNull('#hp-target-bmi'),
                        primary_care_physician: el<HTMLInputElement>('#hp-pcp').value.trim(),
                        emergency_contact: el<HTMLTextAreaElement>('#hp-emergency-contact').value.trim(),
                        medications: el<HTMLTextAreaElement>('#hp-medications').value.trim(),
                        allergies: el<HTMLTextAreaElement>('#hp-allergies').value.trim(),
                        health_history: el<HTMLTextAreaElement>('#hp-health-history').value.trim(),
                        vaccinations: el<HTMLTextAreaElement>('#hp-vaccinations').value.trim(),
                        notes: el<HTMLTextAreaElement>('#hp-notes').value.trim(),
                    }
                    const res = await api('PUT', '/api/health/profile', payload)
                    if (res.ok) setInlineStatus('#hp-status', 'Saved.', 'ok')
                    else setInlineStatus('#hp-status', await apiError(res), 'error')
                })
            },
        },
    ]

    const suiteItems = ((window.LuminSuiteMenu as unknown as SuiteMenuExt)?.getItems?.() || [])
        .filter((item) => item.key !== 'settings' && item.key !== 'health' && item.key !== 'homepage')
    for (const item of suiteItems) {
        const sec: SectionDef = {
            id: `pref-${item.key}`,
            label: item.label,
            group: 'Preferences',
            subtitle: `App-specific settings for ${item.label}.`,
            appId: item.key,
            load: () => loadScopedSettings(item.key),
            render: (data) => renderGenericApp(sec, data as Record<string, unknown>),
            bind: () => {
                el('#btn-save-generic').addEventListener('click', async () => {
                    setInlineStatus('#generic-status', 'Saving…')
                    try {
                        const parsed = JSON.parse(el<HTMLTextAreaElement>('#generic-json').value) as Record<string, unknown>
                        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                            throw new Error('Settings must be a JSON object.')
                        }
                        await saveScopedSettings(item.key, parsed)
                        setInlineStatus('#generic-status', 'Saved.', 'ok')
                    } catch (e) {
                        setInlineStatus('#generic-status', e instanceof Error ? e.message : 'Invalid JSON', 'error')
                    }
                })
            },
        }
        sections.push(sec)
    }

    return sections
}

// ── Navigation & Boot ─────────────────────────────────────────────────────────

function renderNav(): void {
    const groups = new Map<string, SectionDef[]>()
    for (const s of state.sections) {
        const list = groups.get(s.group) || []
        list.push(s)
        groups.set(s.group, list)
    }

    el('#settings-nav').innerHTML = Array.from(groups.entries()).map(([group, items]) => `
        <div>
            <p class="px-2.5 text-[11px] font-semibold uppercase tracking-wider text-g-gray mb-1.5">${escHtml(group)}</p>
            <div class="space-y-0.5">
                ${items.map((s) => {
                    const active = s.id === state.activeSectionId
                    return `
                        <button type="button" data-sec="${escHtml(s.id)}"
                            class="w-full text-left px-3 py-2 rounded-[10px] text-sm transition-colors ${
                                active ? 'bg-blue-50 text-g-blue font-semibold' : 'text-g-black hover:bg-[#F3F4F6] font-medium'
                            }">
                            ${escHtml(s.label)}
                        </button>`
                }).join('')}
            </div>
        </div>`).join('')
}

async function activateSection(id: string, pushUrl = true): Promise<void> {
    const sec = state.sections.find((s) => s.id === id) || state.sections[0]!
    state.activeSectionId = sec.id
    openMobileNav(false)
    renderNav()

    if (pushUrl) {
        const u = new URL(location.href)
        u.searchParams.set('section', sec.id)
        history.replaceState(null, '', u.toString())
    }

    el('#section-header').innerHTML = `
        <h2 class="text-lg font-semibold text-g-black">${escHtml(sec.label)}</h2>
        <p class="text-xs text-g-gray mt-0.5">${escHtml(sec.subtitle)}</p>`
    el('#section-content').innerHTML = '<div class="bg-white border border-g-border rounded-[18px] p-10 flex items-center justify-center"><div class="spinner"></div></div>'

    try {
        const data = await sec.load()
        el('#section-content').innerHTML = sec.render(data)
        sec.bind?.(data)
    } catch (e) {
        el('#section-content').innerHTML = `<div class="bg-white border border-red-200 rounded-[18px] p-6 text-sm text-red-600">${escHtml(e instanceof Error ? e.message : String(e))}</div>`
    }
}

async function boot(): Promise<void> {
    initSuiteMenu('settings')
    const user = (await requireUser()) as ExtendedUser | null
    if (!user) return

    state.user = user
    applyUserToHeader(user)
    state.sections = buildSections()

    el('#btn-mobile-nav').addEventListener('click', () => openMobileNav(true))
    el('#btn-close-nav').addEventListener('click', () => openMobileNav(false))
    el('#nav-scrim').addEventListener('click', () => openMobileNav(false))
    el('#settings-nav').addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-sec]')
        if (btn?.dataset.sec) void activateSection(btn.dataset.sec)
    })

    const initialSec = new URLSearchParams(location.search).get('section') || 'profile'
    el('#loading').classList.add('hidden')
    el('#workspace').classList.remove('hidden')
    await activateSection(initialSec, false)
}

void boot()
