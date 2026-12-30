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

type AdminStats = {
    users: number
    active_users?: { h24: number; d7: number; d30: number; d90: number }
    api_tokens: number
    rss_feeds: { total: number; active: number }
    rss_items: number
    bookmarks: {
        total: number
        public: number
        private: number
        ai_processed: number
        new_7d: number
        new_30d: number
        ft_completed: number
        ft_failed: number
        ft_short: number
    }
    top_tags: Array<{ tag: string; count: number }>
}

type LastSeenUser = {
    id: number
    slug_prefix: string
    full_name: string | null
    email: string | null
    last_seen_at: number | null
}

type InviteRow = {
    id: number
    code: string
    note: string | null
    max_uses: number
    use_count: number
    expires_at: string
    revoked_at: string | null
    status: string
    created_at: string
}

type FeedRow = {
    id: number
    name: string
    url: string
    is_active: number
    item_count: number
    last_fetched_at: string | null
    last_error: string | null
}

type SystemTokenRow = {
    id: number
    name: string
    slug_prefix: string
    scopes: string[]
    last_used_at: string | null
    expires_at: string | null
}

type AdminUserRow = {
    id: number
    slug_prefix: string
    full_name: string | null
    email: string | null
    is_admin: number
    ai_allow_private: number
    bookmark_count: number
    created_at: string
}

type UserTokenRow = {
    id: number
    name: string
    scopes: string[]
    last_used_at: string | null
    expires_at: string | null
}

type SectionDef = {
    id: string
    label: string
    group: string
    subtitle: string
    load: () => Promise<unknown>
    render: (data: unknown) => string
    bind?: (data: unknown) => void
}

// ── State ─────────────────────────────────────────────────────────────────────

const state = {
    user: null as CurrentUser | null,
    stats: null as AdminStats | null,
    lastSeenUsers: [] as LastSeenUser[],
    sections: [] as SectionDef[],
    activeSectionId: 'stats',
}

const el = <T extends HTMLElement>(sel: string) => qs(sel) as T
const fmt = (n: number | undefined | null) => Number(n ?? 0).toLocaleString()

function openMobileNav(open: boolean): void {
    el('#admin-nav-pane').classList.toggle('-translate-x-full', !open)
    el('#admin-nav-pane').classList.toggle('translate-x-0', open)
    el('#nav-scrim').classList.toggle('hidden', !open)
}

function showTokenReveal(raw: string): void {
    el('#reveal-token-text').textContent = raw
    el('#modal-token-reveal').classList.remove('hidden')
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

function renderStats(d: AdminStats): string {
    const bm = d.bookmarks
    const au = d.active_users || { h24: 0, d7: 0, d30: 0, d90: 0 }
    const ftTotal = (bm.ft_completed || 0) + (bm.ft_failed || 0)
    const ftFailPct = ftTotal > 0 ? ((bm.ft_failed / ftTotal) * 100).toFixed(1) : '0.0'

    return `
        <section class="space-y-4">
            <button id="btn-active-users-row" type="button"
                class="w-full rounded-[18px] border border-g-border bg-white hover:border-g-blue px-5 py-4 flex flex-wrap items-center justify-between gap-3 text-left transition-colors shadow-xs">
                <div class="flex items-center gap-3">
                    <span class="w-9 h-9 rounded-[12px] bg-blue-50 text-g-blue flex items-center justify-center flex-shrink-0">
                        <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                                d="M3 12h4l2.5-7 5 14 2.5-7H21" />
                        </svg>
                    </span>
                    <span class="text-sm font-semibold text-g-black">Active users</span>
                </div>
                <span class="text-sm font-semibold text-g-black tabular-nums">
                    24h: ${fmt(au.h24)} <span class="text-g-border mx-1">|</span> 7d: ${fmt(au.d7)} <span class="text-g-border mx-1">|</span> 30d: ${fmt(au.d30)} <span class="text-g-border mx-1">|</span> 90d: ${fmt(au.d90)}
                </span>
            </button>

            <div class="rounded-[18px] border border-g-border bg-white p-5">
                <p class="text-xs uppercase tracking-[0.22em] text-g-gray">Site</p>
                <h3 class="mt-1 text-base font-semibold text-g-black">Overview</h3>
                <div class="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div class="bg-[#F7F8FA] rounded-[12px] p-3"><p class="text-xs text-g-gray">Users</p><p class="text-2xl font-bold mt-1">${fmt(d.users)}</p></div>
                    <div class="bg-[#F7F8FA] rounded-[12px] p-3"><p class="text-xs text-g-gray">API Tokens</p><p class="text-2xl font-bold mt-1">${fmt(d.api_tokens)}</p></div>
                    <div class="bg-[#F7F8FA] rounded-[12px] p-3"><p class="text-xs text-g-gray">RSS Feeds</p><p class="text-2xl font-bold mt-1">${fmt(d.rss_feeds?.total)}</p><p class="text-[11px] text-g-gray">${fmt(d.rss_feeds?.active)} active</p></div>
                    <div class="bg-[#F7F8FA] rounded-[12px] p-3"><p class="text-xs text-g-gray">RSS Items</p><p class="text-2xl font-bold mt-1">${fmt(d.rss_items)}</p></div>
                </div>
            </div>

            <div class="rounded-[18px] border border-g-border bg-white p-5">
                <p class="text-xs uppercase tracking-[0.22em] text-g-gray">Bookmarks</p>
                <h3 class="mt-1 text-base font-semibold text-g-black">Statistics</h3>
                <div class="mt-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                    <div class="bg-[#F7F8FA] rounded-[12px] p-3"><p class="text-xs text-g-gray">Total</p><p class="text-2xl font-bold mt-1">${fmt(bm.total)}</p></div>
                    <div class="bg-[#F7F8FA] rounded-[12px] p-3"><p class="text-xs text-g-gray">Public</p><p class="text-2xl font-bold text-green-600 mt-1">${fmt(bm.public)}</p></div>
                    <div class="bg-[#F7F8FA] rounded-[12px] p-3"><p class="text-xs text-g-gray">Private</p><p class="text-2xl font-bold mt-1">${fmt(bm.private)}</p></div>
                    <div class="bg-[#F7F8FA] rounded-[12px] p-3"><p class="text-xs text-g-gray">AI Processed</p><p class="text-2xl font-bold text-purple-600 mt-1">${fmt(bm.ai_processed)}</p></div>
                    <div class="bg-[#F7F8FA] rounded-[12px] p-3"><p class="text-xs text-g-gray">Full Text</p><p class="text-xl font-bold text-g-blue mt-1">${fmt(bm.ft_completed)}</p><p class="text-[11px] text-g-gray">${fmt(bm.ft_failed)} failed (${ftFailPct}%)</p></div>
                    <div class="bg-[#F7F8FA] rounded-[12px] p-3"><p class="text-xs text-g-gray">New (7d)</p><p class="text-2xl font-bold mt-1">${fmt(bm.new_7d)}</p></div>
                    <div class="bg-[#F7F8FA] rounded-[12px] p-3"><p class="text-xs text-g-gray">New (30d)</p><p class="text-2xl font-bold mt-1">${fmt(bm.new_30d)}</p></div>
                </div>
                ${d.top_tags?.length ? `
                    <div class="mt-5 pt-4 border-t border-g-border/80">
                        <p class="text-xs font-semibold uppercase tracking-wider text-g-gray mb-2.5">Top Tags</p>
                        <div class="flex flex-wrap gap-1.5">${d.top_tags.map((t) => `<span class="text-xs bg-[#F3F4F6] text-g-black px-2.5 py-1 rounded-full">#${escHtml(t.tag)} <span class="text-g-gray tabular-nums">${t.count}</span></span>`).join('')}</div>
                    </div>` : ''}
            </div>
        </section>`
}

function renderLastSeenRows(users: LastSeenUser[], query: string): string {
    const q = query.trim().toLowerCase()
    const filtered = q
        ? users.filter((u) =>
            (u.full_name || '').toLowerCase().includes(q)
            || (u.email || '').toLowerCase().includes(q)
            || (u.slug_prefix || '').toLowerCase().includes(q))
        : users

    if (!filtered.length) return '<p class="px-5 py-6 text-sm text-g-gray text-center">No matching users.</p>'
    return filtered.map((u) => {
        const name = u.full_name || `@${u.slug_prefix}`
        const secondary = u.email || `@${u.slug_prefix}`
        const seen = u.last_seen_at ? new Date(u.last_seen_at).toLocaleString() : 'Never'
        return `
            <div class="px-5 py-3.5 flex flex-wrap items-center justify-between gap-2 text-sm">
                <div class="min-w-0 truncate">
                    <span class="font-semibold text-g-black">${escHtml(name)}</span>
                    <span class="text-g-gray"> · ${escHtml(secondary)}</span>
                </div>
                <span class="text-xs text-g-gray tabular-nums flex-shrink-0">${escHtml(seen)}</span>
            </div>`
    }).join('')
}

function renderLastSeen(users: LastSeenUser[]): string {
    return `
        <section class="space-y-4">
            <div class="relative">
                <svg class="w-4 h-4 text-g-gray/70 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                    fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                        d="M21 21l-4.35-4.35M10.5 18a7.5 7.5 0 110-15 7.5 7.5 0 010 15z" />
                </svg>
                <input id="last-seen-search" type="search" placeholder="Search by name or email..."
                    class="w-full bg-white border border-g-border rounded-[12px] pl-10 pr-4 py-2.5 text-sm focus:outline-none focus:border-g-blue">
            </div>
            <div id="last-seen-list" class="rounded-[18px] border border-g-border bg-white divide-y divide-g-border/70 overflow-hidden">
                ${renderLastSeenRows(users, '')}
            </div>
        </section>`
}

function renderInvites(invites: InviteRow[]): string {
    return `
        <section class="space-y-5">
            <div class="rounded-[18px] border border-g-border bg-white p-5 space-y-3">
                <p class="text-xs uppercase tracking-[0.22em] text-g-gray">Create Invite</p>
                <div class="grid sm:grid-cols-3 gap-3">
                    <input id="inv-note" type="text" placeholder="Note (e.g. for Alex)"
                        class="border border-g-border rounded-[10px] px-3 py-2 text-sm focus:outline-none focus:border-g-blue">
                    <input id="inv-max-uses" type="number" min="1" value="1" placeholder="Max uses"
                        class="border border-g-border rounded-[10px] px-3 py-2 text-sm focus:outline-none focus:border-g-blue">
                    <input id="inv-expires-days" type="number" min="1" value="7" placeholder="Expires (days)"
                        class="border border-g-border rounded-[10px] px-3 py-2 text-sm focus:outline-none focus:border-g-blue">
                </div>
                <button id="btn-create-invite" type="button"
                    class="bg-g-blue hover:bg-blue-600 text-white text-xs font-semibold px-4 py-2 rounded-full">
                    Generate &amp; Copy Invite Link
                </button>
            </div>

            <div class="rounded-[18px] border border-g-border bg-white p-5 space-y-2.5">
                <p class="text-xs uppercase tracking-[0.22em] text-g-gray">Invites (${invites.length})</p>
                ${invites.length ? invites.map((i) => {
                    const url = `${location.origin}/login?mode=register&next=%2Fstart&invite=${encodeURIComponent(i.code)}`
                    const active = i.status === 'active'
                    return `
                        <div class="bg-[#FAFAFA] border border-g-border/80 rounded-[12px] p-3.5 flex flex-wrap items-center justify-between gap-3">
                            <div class="min-w-0">
                                <div class="flex items-center gap-2">
                                    <span class="text-sm font-semibold text-g-black">${escHtml(i.note || i.code.slice(0, 10))}</span>
                                    <span class="text-[10px] font-semibold px-2 py-0.5 rounded-full ${active ? 'bg-green-50 text-green-700' : 'bg-gray-100 text-g-gray'}">${escHtml(i.status)}</span>
                                </div>
                                <p class="text-[11px] text-g-gray mt-0.5">Uses: ${i.use_count}/${i.max_uses} · Expires ${escHtml(new Date(i.expires_at).toLocaleDateString())}</p>
                            </div>
                            <div class="flex items-center gap-2 text-xs flex-shrink-0">
                                ${active ? `<button type="button" data-copy-invite="${escHtml(url)}" class="text-g-blue hover:underline">Copy link</button>` : ''}
                                <button type="button" data-redemptions-id="${i.id}" data-redemptions-label="${escHtml(i.note || i.code.slice(0, 10))}" class="text-g-gray hover:text-g-blue">Redemptions</button>
                                ${active ? `<button type="button" data-revoke-invite="${i.id}" class="text-red-500 hover:underline">Revoke</button>` : ''}
                            </div>
                        </div>`
                }).join('') : '<p class="text-sm text-g-gray">No invite codes yet.</p>'}
            </div>
        </section>`
}

function renderFeeds(feeds: FeedRow[]): string {
    return `
        <section class="space-y-5">
            <div class="rounded-[18px] border border-g-border bg-white p-5 space-y-3">
                <p class="text-xs uppercase tracking-[0.22em] text-g-gray">Add RSS Feed</p>
                <div class="grid sm:grid-cols-2 gap-3">
                    <input id="feed-url" type="url" placeholder="https://example.com/rss.xml"
                        class="border border-g-border rounded-[10px] px-3 py-2 text-sm focus:outline-none focus:border-g-blue">
                    <input id="feed-name" type="text" placeholder="Feed name"
                        class="border border-g-border rounded-[10px] px-3 py-2 text-sm focus:outline-none focus:border-g-blue">
                </div>
                <div class="flex items-center gap-2">
                    <button id="btn-test-feed" type="button" class="border border-g-border hover:border-g-blue text-g-black text-xs font-medium px-4 py-2 rounded-full">Test URL</button>
                    <button id="btn-add-feed" type="button" class="bg-g-blue hover:bg-blue-600 text-white text-xs font-semibold px-4 py-2 rounded-full">Add Feed</button>
                </div>
                <p id="feed-test-out" class="hidden text-xs rounded-[10px] px-3 py-2"></p>
            </div>

            <div class="rounded-[18px] border border-g-border bg-white p-5 space-y-2.5">
                <p class="text-xs uppercase tracking-[0.22em] text-g-gray">Feeds (${feeds.length})</p>
                ${feeds.length ? feeds.map((f) => `
                    <div class="bg-[#FAFAFA] border border-g-border/80 rounded-[12px] p-3.5 flex flex-wrap items-center justify-between gap-3">
                        <div class="min-w-0 flex-1">
                            <p class="text-sm font-semibold text-g-black truncate">${escHtml(f.name)} <span class="text-[11px] font-normal text-g-gray">(${f.item_count} items)</span></p>
                            <p class="text-xs text-g-gray truncate">${escHtml(f.url)}</p>
                            ${f.last_error ? `<p class="text-[11px] text-red-500 mt-0.5 truncate">${escHtml(f.last_error)}</p>` : ''}
                        </div>
                        <div class="flex items-center gap-2 text-xs flex-shrink-0">
                            <button type="button" data-fetch-feed="${f.id}" class="text-g-blue hover:underline">Fetch</button>
                            <button type="button" data-toggle-feed="${f.id}" data-active="${f.is_active}" class="text-g-gray hover:text-g-black">${f.is_active === 1 ? 'Disable' : 'Enable'}</button>
                            <button type="button" data-del-feed="${f.id}" data-name="${escHtml(f.name)}" class="text-red-500 hover:underline">Delete</button>
                        </div>
                    </div>`).join('') : '<p class="text-sm text-g-gray">No feeds configured.</p>'}
            </div>
        </section>`
}

function renderSystemTokens(tokens: SystemTokenRow[]): string {
    return `
        <section class="rounded-[18px] border border-g-border bg-white p-5 space-y-2.5">
            <p class="text-xs uppercase tracking-[0.22em] text-g-gray">All API Tokens (${tokens.length})</p>
            ${tokens.length ? tokens.map((t) => `
                <div class="bg-[#FAFAFA] border border-g-border/80 rounded-[12px] p-3.5 flex flex-wrap items-center justify-between gap-3">
                    <div class="min-w-0">
                        <p class="text-sm font-semibold text-g-black">${escHtml(t.name)} <span class="text-xs font-normal text-g-gray">· @${escHtml(t.slug_prefix)}</span></p>
                        <p class="text-[11px] text-g-gray">Last used: ${t.last_used_at ? escHtml(new Date(t.last_used_at).toLocaleDateString()) : 'never'}</p>
                    </div>
                    <button type="button" data-admin-revoke-tok="${t.id}" data-name="${escHtml(t.name)}"
                        class="text-xs font-medium border border-red-200 text-red-500 hover:bg-red-50 px-3 py-1.5 rounded-full">Revoke</button>
                </div>`).join('') : '<p class="text-sm text-g-gray">No API tokens exist.</p>'}
        </section>`
}

function renderUsers(users: AdminUserRow[]): string {
    return `
        <section class="rounded-[18px] border border-g-border bg-white p-5 space-y-2.5">
            <p class="text-xs uppercase tracking-[0.22em] text-g-gray">Users (${users.length})</p>
            ${users.map((u) => {
                const isSelf = u.id === state.user?.id
                return `
                    <div class="bg-[#FAFAFA] border border-g-border/80 rounded-[12px] p-3.5 flex flex-wrap items-center justify-between gap-3">
                        <div class="min-w-0">
                            <div class="flex items-center gap-2 flex-wrap">
                                <span class="text-sm font-semibold text-g-black">${escHtml(u.full_name || `@${u.slug_prefix}`)}</span>
                                <span class="text-xs text-g-gray">@${escHtml(u.slug_prefix)}</span>
                                ${u.is_admin === 1 ? '<span class="text-[10px] font-semibold bg-blue-50 text-g-blue px-2 py-0.5 rounded-full">Admin</span>' : ''}
                            </div>
                            <p class="text-xs text-g-gray mt-0.5">${escHtml(u.email || '—')} · ${fmt(u.bookmark_count)} bookmarks</p>
                        </div>
                        <div class="flex items-center gap-2 text-xs flex-shrink-0 flex-wrap">
                            <button type="button" data-toggle-ai-priv="${u.id}" data-val="${u.ai_allow_private}"
                                class="border border-g-border bg-white hover:border-g-blue px-2.5 py-1 rounded-full text-g-gray">
                                AI Private: ${u.ai_allow_private === 1 ? 'On' : 'Off'}
                            </button>
                            ${!isSelf ? `
                                <button type="button" data-toggle-admin="${u.id}" data-val="${u.is_admin}" data-handle="${escHtml(u.slug_prefix)}"
                                    class="border border-g-border bg-white hover:border-g-blue px-2.5 py-1 rounded-full text-g-gray">
                                    ${u.is_admin === 1 ? 'Remove Admin' : 'Make Admin'}
                                </button>
                                <button type="button" data-del-user="${u.id}" data-handle="${escHtml(u.slug_prefix)}"
                                    class="border border-red-200 bg-white text-red-500 hover:bg-red-50 px-2.5 py-1 rounded-full">Delete</button>` : ''}
                        </div>
                    </div>`
            }).join('')}
        </section>`
}

function renderMyTokens(tokens: UserTokenRow[]): string {
    return `
        <section class="space-y-5">
            <div class="rounded-[18px] border border-g-border bg-white p-5 space-y-3">
                <p class="text-xs uppercase tracking-[0.22em] text-g-gray">Create Token</p>
                <div class="grid sm:grid-cols-2 gap-3">
                    <input id="ut-name" type="text" placeholder="Token name"
                        class="border border-g-border rounded-[10px] px-3 py-2 text-sm focus:outline-none focus:border-g-blue">
                    <select id="ut-expiry" class="border border-g-border rounded-[10px] px-3 py-2 text-sm focus:outline-none focus:border-g-blue">
                        <option value="">No expiration</option>
                        <option value="30d">30 days</option>
                        <option value="90d">90 days</option>
                        <option value="1y">1 year</option>
                    </select>
                </div>
                <div class="flex flex-wrap gap-3 text-xs">
                    <label class="inline-flex items-center gap-1.5"><input type="checkbox" class="ut-scope" value="posts:read" checked> posts:read</label>
                    <label class="inline-flex items-center gap-1.5"><input type="checkbox" class="ut-scope" value="posts:write"> posts:write</label>
                    <label class="inline-flex items-center gap-1.5"><input type="checkbox" class="ut-scope" value="tags:read" checked> tags:read</label>
                    <label class="inline-flex items-center gap-1.5"><input type="checkbox" class="ut-scope" value="rss:read"> rss:read</label>
                </div>
                <button id="btn-create-ut" type="button" class="bg-g-blue hover:bg-blue-600 text-white text-xs font-semibold px-4 py-2 rounded-full">Create Token</button>
            </div>

            <div class="rounded-[18px] border border-g-border bg-white p-5 space-y-2.5">
                <p class="text-xs uppercase tracking-[0.22em] text-g-gray">My Tokens (${tokens.length})</p>
                ${tokens.length ? tokens.map((t) => `
                    <div class="bg-[#FAFAFA] border border-g-border/80 rounded-[12px] p-3.5 flex items-center justify-between gap-3">
                        <div class="min-w-0">
                            <p class="text-sm font-semibold text-g-black">${escHtml(t.name)}</p>
                            <p class="text-[11px] text-g-gray">${(t.scopes || []).join(', ')}</p>
                        </div>
                        <div class="flex gap-2.5 text-xs flex-shrink-0">
                            <button type="button" data-rot-ut="${t.id}" class="text-g-blue hover:underline">Rotate</button>
                            <button type="button" data-rev-ut="${t.id}" class="text-red-500 hover:underline">Revoke</button>
                        </div>
                    </div>`).join('') : '<p class="text-sm text-g-gray">No tokens yet.</p>'}
            </div>
        </section>`
}

// ── Section Registry ──────────────────────────────────────────────────────────

function buildSections(): SectionDef[] {
    return [
        {
            id: 'stats',
            label: 'Stats',
            group: 'Admin',
            subtitle: 'System-wide bookmark, user, feed, and AI statistics across all accounts.',
            load: async () => state.stats!,
            render: (d) => renderStats(d as AdminStats),
            bind: () => {
                el('#btn-active-users-row').addEventListener('click', () => { void activateSection('last-seen') })
            },
        },
        {
            id: 'last-seen',
            label: 'Last Seen',
            group: 'Admin',
            subtitle: 'Most recently active users, sorted by last seen.',
            load: async () => {
                const res = await api('GET', '/api/admin/last-seen')
                if (!res.ok) throw new Error(await apiError(res))
                const json = (await res.json()) as { users?: LastSeenUser[] }
                state.lastSeenUsers = json.users || []
                return state.lastSeenUsers
            },
            render: (d) => renderLastSeen(d as LastSeenUser[]),
            bind: () => {
                el<HTMLInputElement>('#last-seen-search').addEventListener('input', (e) => {
                    el('#last-seen-list').innerHTML = renderLastSeenRows(state.lastSeenUsers, (e.target as HTMLInputElement).value)
                })
            },
        },
        {
            id: 'invite-codes',
            label: 'Invite Codes',
            group: 'Admin',
            subtitle: 'Create and manage invite links.',
            load: async () => {
                const res = await api('GET', '/api/admin/invites')
                if (!res.ok) throw new Error(await apiError(res))
                return ((await res.json()) as { invites?: InviteRow[] }).invites || []
            },
            render: (d) => renderInvites(d as InviteRow[]),
            bind: () => {
                el('#btn-create-invite').addEventListener('click', async () => {
                    const note = el<HTMLInputElement>('#inv-note').value.trim()
                    const max_uses = parseInt(el<HTMLInputElement>('#inv-max-uses').value, 10) || 1
                    const expires_in_days = parseInt(el<HTMLInputElement>('#inv-expires-days').value, 10) || 7
                    const res = await api('POST', '/api/admin/invites', { note: note || undefined, max_uses, expires_in_days })
                    if (!res.ok) { alert(await apiError(res)); return }
                    const data = (await res.json()) as { invite: { code: string } }
                    const url = `${location.origin}/login?mode=register&next=%2Fstart&invite=${encodeURIComponent(data.invite.code)}`
                    await navigator.clipboard.writeText(url).catch(() => null)
                    alert(`Invite link copied:\n\n${url}`)
                    await activateSection('invite-codes', false)
                })
                el('#section-content').querySelectorAll<HTMLButtonElement>('[data-copy-invite]').forEach((b) => {
                    b.addEventListener('click', async () => {
                        await navigator.clipboard.writeText(b.dataset.copyInvite!)
                        b.textContent = 'Copied!'
                        setTimeout(() => { b.textContent = 'Copy link' }, 1500)
                    })
                })
                el('#section-content').querySelectorAll<HTMLButtonElement>('[data-revoke-invite]').forEach((b) => {
                    b.addEventListener('click', async () => {
                        if (!confirm('Revoke this invite code?')) return
                        const res = await api('PATCH', `/api/admin/invites/${b.dataset.revokeInvite}/revoke`)
                        if (!res.ok) { alert(await apiError(res)); return }
                        await activateSection('invite-codes', false)
                    })
                })
                el('#section-content').querySelectorAll<HTMLButtonElement>('[data-redemptions-id]').forEach((b) => {
                    b.addEventListener('click', async () => {
                        el('#redemptions-title').textContent = `Redemptions: ${b.dataset.redemptionsLabel}`
                        el('#redemptions-body').innerHTML = '<p class="text-xs text-g-gray py-4 text-center">Loading…</p>'
                        el('#modal-redemptions').classList.remove('hidden')
                        const res = await api('GET', `/api/admin/invites/${b.dataset.redemptionsId}/redemptions`)
                        if (!res.ok) { el('#redemptions-body').innerHTML = `<p class="text-xs text-red-500">${escHtml(await apiError(res))}</p>`; return }
                        const { redemptions = [] } = (await res.json()) as { redemptions?: Array<{ slug_prefix: string; email?: string; created_at: string }> }
                        el('#redemptions-body').innerHTML = redemptions.length
                            ? redemptions.map((r) => `<div class="bg-[#FAFAFA] border border-g-border/80 rounded-[10px] p-3 text-xs"><p class="font-semibold text-g-black">@${escHtml(r.slug_prefix)}</p><p class="text-g-gray">${escHtml(r.email || '')} · ${escHtml(new Date(r.created_at).toLocaleString())}</p></div>`).join('')
                            : '<p class="text-xs text-g-gray py-4 text-center">No redemptions yet.</p>'
                    })
                })
            },
        },
        {
            id: 'rss-feeds',
            label: 'RSS Feeds',
            group: 'Admin',
            subtitle: 'Manage RSS feeds and manual ingestion.',
            load: async () => {
                const res = await api('GET', '/api/admin/feeds')
                if (!res.ok) throw new Error(await apiError(res))
                return ((await res.json()) as { feeds?: FeedRow[] }).feeds || []
            },
            render: (d) => renderFeeds(d as FeedRow[]),
            bind: () => {
                el('#btn-test-feed').addEventListener('click', async () => {
                    const url = el<HTMLInputElement>('#feed-url').value.trim()
                    if (!url) return
                    const out = el('#feed-test-out')
                    out.className = 'text-xs rounded-[10px] px-3 py-2 bg-gray-100 text-g-gray'
                    out.textContent = 'Testing…'
                    const res = await api('POST', '/api/admin/feeds/test', { url })
                    const data = (await res.json().catch(() => ({}))) as { feed_title?: string; item_count?: number; error?: string }
                    if (!res.ok || data.error) {
                        out.className = 'text-xs rounded-[10px] px-3 py-2 bg-red-50 text-red-700'
                        out.textContent = `✗ ${data.error || 'Failed'}`
                        return
                    }
                    out.className = 'text-xs rounded-[10px] px-3 py-2 bg-green-50 text-green-800'
                    out.textContent = `✓ "${data.feed_title}" — ${data.item_count} items`
                    const nameInput = el<HTMLInputElement>('#feed-name')
                    if (!nameInput.value.trim() && data.feed_title) nameInput.value = data.feed_title
                })
                el('#btn-add-feed').addEventListener('click', async () => {
                    const url = el<HTMLInputElement>('#feed-url').value.trim()
                    const name = el<HTMLInputElement>('#feed-name').value.trim()
                    if (!url || !name) { alert('Enter both URL and name.'); return }
                    const res = await api('POST', '/api/admin/feeds', { url, name })
                    if (!res.ok) { alert(await apiError(res)); return }
                    await activateSection('rss-feeds', false)
                })
                el('#section-content').querySelectorAll<HTMLButtonElement>('[data-fetch-feed]').forEach((b) => {
                    b.addEventListener('click', async () => {
                        b.disabled = true
                        const res = await api('POST', `/api/admin/feeds/${b.dataset.fetchFeed}/fetch`)
                        const data = (await res.json().catch(() => ({}))) as { fetched?: number; inserted?: number; error?: string }
                        if (!res.ok) alert(data.error || 'Fetch failed')
                        else alert(`Fetched ${data.fetched ?? 0} items (${data.inserted ?? 0} new).`)
                        await activateSection('rss-feeds', false)
                    })
                })
                el('#section-content').querySelectorAll<HTMLButtonElement>('[data-toggle-feed]').forEach((b) => {
                    b.addEventListener('click', async () => {
                        const res = await api('PATCH', `/api/admin/feeds/${b.dataset.toggleFeed}`, { is_active: b.dataset.active !== '1' })
                        if (!res.ok) { alert(await apiError(res)); return }
                        await activateSection('rss-feeds', false)
                    })
                })
                el('#section-content').querySelectorAll<HTMLButtonElement>('[data-del-feed]').forEach((b) => {
                    b.addEventListener('click', async () => {
                        if (!confirm(`Delete feed "${b.dataset.name}" and all its items?`)) return
                        const res = await api('DELETE', `/api/admin/feeds/${b.dataset.delFeed}`)
                        if (!res.ok) { alert(await apiError(res)); return }
                        await activateSection('rss-feeds', false)
                    })
                })
            },
        },
        {
            id: 'revoke-api-tokens',
            label: 'Revoke API Tokens',
            group: 'Admin',
            subtitle: 'Revoke system-wide API tokens.',
            load: async () => {
                const res = await api('GET', '/api/admin/tokens')
                if (!res.ok) throw new Error(await apiError(res))
                return ((await res.json()) as { tokens?: SystemTokenRow[] }).tokens || []
            },
            render: (d) => renderSystemTokens(d as SystemTokenRow[]),
            bind: () => {
                el('#section-content').querySelectorAll<HTMLButtonElement>('[data-admin-revoke-tok]').forEach((b) => {
                    b.addEventListener('click', async () => {
                        if (!confirm(`Revoke token "${b.dataset.name}"?`)) return
                        const res = await api('DELETE', `/api/admin/tokens/${b.dataset.adminRevokeTok}`)
                        if (!res.ok) { alert(await apiError(res)); return }
                        await activateSection('revoke-api-tokens', false)
                    })
                })
            },
        },
        {
            id: 'users',
            label: 'Users',
            group: 'Admin',
            subtitle: 'Manage user accounts and permissions.',
            load: async () => {
                const res = await api('GET', '/api/admin/users')
                if (!res.ok) throw new Error(await apiError(res))
                return ((await res.json()) as { users?: AdminUserRow[] }).users || []
            },
            render: (d) => renderUsers(d as AdminUserRow[]),
            bind: () => {
                el('#section-content').querySelectorAll<HTMLButtonElement>('[data-toggle-ai-priv]').forEach((b) => {
                    b.addEventListener('click', async () => {
                        const res = await api('PATCH', `/api/admin/users/${b.dataset.toggleAiPriv}`, { ai_allow_private: b.dataset.val !== '1' })
                        if (!res.ok) { alert(await apiError(res)); return }
                        await activateSection('users', false)
                    })
                })
                el('#section-content').querySelectorAll<HTMLButtonElement>('[data-toggle-admin]').forEach((b) => {
                    b.addEventListener('click', async () => {
                        const makeAdmin = b.dataset.val !== '1'
                        if (!confirm(`${makeAdmin ? 'Grant admin to' : 'Remove admin from'} @${b.dataset.handle}?`)) return
                        const res = await api('PATCH', `/api/admin/users/${b.dataset.toggleAdmin}`, { is_admin: makeAdmin })
                        if (!res.ok) { alert(await apiError(res)); return }
                        await activateSection('users', false)
                    })
                })
                el('#section-content').querySelectorAll<HTMLButtonElement>('[data-del-user]').forEach((b) => {
                    b.addEventListener('click', async () => {
                        if (!confirm(`Delete @${b.dataset.handle} and all their data? This cannot be undone.`)) return
                        const res = await api('DELETE', `/api/admin/users/${b.dataset.delUser}`)
                        if (!res.ok) { alert(await apiError(res)); return }
                        await activateSection('users', false)
                    })
                })
            },
        },
        {
            id: 'reports',
            label: 'Link Usage',
            group: 'Reports',
            subtitle: 'Global /go/ short link usage across all users — click dates, browsers, devices, and referrers.',
            load: () => loadSlugReportInitial('/api/admin/reports'),
            render: (data) => renderSlugReportSection(data as SlugSearchItem[], { isGlobal: true }),
            bind: (data) => {
                bindSlugReportSection(el('#section-content'), data as SlugSearchItem[], {
                    apiBase: '/api/admin/reports',
                    isGlobal: true,
                })
            },
        },
        {
            id: 'user-api-tokens',
            label: 'My Admin API Tokens',
            group: 'Account',
            subtitle: 'Personal API tokens tied to your admin account.',
            load: async () => {
                const res = await api('GET', '/api/v1/tokens')
                if (!res.ok) throw new Error(await apiError(res))
                return ((await res.json()) as { data?: UserTokenRow[] }).data || []
            },
            render: (d) => renderMyTokens(d as UserTokenRow[]),
            bind: () => {
                el('#btn-create-ut').addEventListener('click', async () => {
                    const name = el<HTMLInputElement>('#ut-name').value.trim()
                    if (!name) { alert('Enter a token name.'); return }
                    const scopes = Array.from(document.querySelectorAll<HTMLInputElement>('.ut-scope:checked')).map((c) => c.value)
                    const expires_at = expiryToIso(el<HTMLSelectElement>('#ut-expiry').value)
                    const res = await api('POST', '/api/v1/tokens', { name, scopes, ...(expires_at ? { expires_at } : {}) })
                    if (!res.ok) { alert(await apiError(res)); return }
                    const json = (await res.json()) as { token?: string }
                    if (json.token) showTokenReveal(json.token)
                    await activateSection('user-api-tokens', false)
                })
                el('#section-content').querySelectorAll<HTMLButtonElement>('[data-rot-ut]').forEach((b) => {
                    b.addEventListener('click', async () => {
                        const res = await api('POST', `/api/v1/tokens/${b.dataset.rotUt}/rotate`, {})
                        if (!res.ok) { alert(await apiError(res)); return }
                        const json = (await res.json()) as { token?: string }
                        if (json.token) showTokenReveal(json.token)
                        await activateSection('user-api-tokens', false)
                    })
                })
                el('#section-content').querySelectorAll<HTMLButtonElement>('[data-rev-ut]').forEach((b) => {
                    b.addEventListener('click', async () => {
                        if (!confirm('Revoke this token?')) return
                        const res = await api('DELETE', `/api/v1/tokens/${b.dataset.revUt}`)
                        if (!res.ok) { alert(await apiError(res)); return }
                        await activateSection('user-api-tokens', false)
                    })
                })
            },
        },
    ]
}

// ── Navigation & Boot ─────────────────────────────────────────────────────────

function renderNav(): void {
    const groups = new Map<string, SectionDef[]>()
    for (const s of state.sections) {
        const list = groups.get(s.group) || []
        list.push(s)
        groups.set(s.group, list)
    }

    el('#admin-nav').innerHTML = Array.from(groups.entries()).map(([group, items]) => `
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
    initSuiteMenu('admin')
    const user = await requireUser()
    if (!user) return

    state.user = user
    applyUserToHeader(user)

    const statsRes = await api('GET', '/api/admin/stats')
    if (statsRes.status === 403) {
        el('#loading').classList.add('hidden')
        el('#no-access').classList.remove('hidden')
        return
    }
    if (!statsRes.ok) {
        el('#loading').classList.add('hidden')
        el('#no-access').classList.remove('hidden')
        return
    }
    state.stats = (await statsRes.json()) as AdminStats
    state.sections = buildSections()

    el('#btn-mobile-nav').addEventListener('click', () => openMobileNav(true))
    el('#btn-close-nav').addEventListener('click', () => openMobileNav(false))
    el('#nav-scrim').addEventListener('click', () => openMobileNav(false))
    el('#admin-nav').addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-sec]')
        if (btn?.dataset.sec) void activateSection(btn.dataset.sec)
    })

    el('#btn-close-redemptions').addEventListener('click', () => el('#modal-redemptions').classList.add('hidden'))
    el('#btn-close-reveal').addEventListener('click', () => el('#modal-token-reveal').classList.add('hidden'))
    el('#btn-copy-reveal').addEventListener('click', async () => {
        await navigator.clipboard.writeText(el('#reveal-token-text').textContent || '')
        el('#btn-copy-reveal').textContent = 'Copied!'
        setTimeout(() => { el('#btn-copy-reveal').textContent = 'Copy' }, 1500)
    })

    const initialSec = new URLSearchParams(location.search).get('section') || 'stats'
    el('#loading').classList.add('hidden')
    el('#workspace').classList.remove('hidden')
    await activateSection(initialSec, false)
}

void boot()
