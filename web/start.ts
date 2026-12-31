import { escHtml, qs } from './lib/dom.ts'
import type { CurrentUser } from './lib/session.ts'

type SuiteItem = { key: string; href: string; label: string }

type SuiteMenuExt = {
    getItems?: () => SuiteItem[]
    getAdminItems?: () => SuiteItem[]
}

const ICONS: Record<string, { bg: string; fg: string; path: string }> = {
    dashboard: { bg: 'bg-blue-50', fg: 'text-blue-600', path: 'M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6' },
    news: { bg: 'bg-emerald-50', fg: 'text-emerald-600', path: 'M19 20H5a2 2 0 01-2-2V6a2 2 0 012-2h10a2 2 0 012 2v1m2 13a2 2 0 01-2-2V7m2 13a2 2 0 002-2V9a2 2 0 00-2-2h-2m-4-3H9M7 16h6M7 12h6m-6-4h.01' },
    explore: { bg: 'bg-violet-50', fg: 'text-violet-600', path: 'M9 20l-5.447-2.724A1 1 0 013 16.382V5.618a1 1 0 011.447-.894L9 7m0 13l6-3m-6 3V7m6 10l4.553 2.276A1 1 0 0021 18.382V7.618a1 1 0 00-.553-.894L15 4m0 13V4m0 0L9 7' },
    chat: { bg: 'bg-cyan-50', fg: 'text-cyan-600', path: 'M8 10h8M8 14h5m8 7l-4-4H6a2 2 0 01-2-2V6a2 2 0 012-2h12a2 2 0 012 2v9a2 2 0 01-2 2z' },
    notes: { bg: 'bg-amber-50', fg: 'text-amber-700', path: 'M9 2h6a2 2 0 012 2v16l-5-3-5 3V4a2 2 0 012-2z' },
    health: { bg: 'bg-rose-50', fg: 'text-rose-600', path: 'M12 21s-7-4.35-9.33-8.1A5.5 5.5 0 0112 4.5a5.5 5.5 0 019.33 8.4C19 16.65 12 21 12 21z' },
    drive: { bg: 'bg-lime-50', fg: 'text-lime-700', path: 'M4 7h16M4 7l2 12h12l2-12M10 11v4m4-4v4' },
    blog: { bg: 'bg-orange-50', fg: 'text-orange-600', path: 'M4 19.5A2.5 2.5 0 016.5 17H20M4 19.5A2.5 2.5 0 006.5 22H20V2H6.5A2.5 2.5 0 004 4.5v15z' },
    homepage: { bg: 'bg-sky-50', fg: 'text-sky-600', path: 'M3 12l9-9 9 9M5 10v10a1 1 0 001 1h4v-6h4v6h4a1 1 0 001-1V10' },
    settings: { bg: 'bg-slate-100', fg: 'text-slate-700', path: 'M12 8c-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4-1.79-4-4-4zm8.94 4a7.94 7.94 0 00-.34-2l2.02-1.57-2-3.46-2.46.99a8.16 8.16 0 00-1.74-1L16 1h-4l-.42 2.96a8.16 8.16 0 00-1.74 1l-2.46-.99-2 3.46L7.4 10a8.2 8.2 0 000 4l-2.02 1.57 2 3.46 2.46-.99a8.16 8.16 0 001.74 1L12 23h4l.42-2.96a8.16 8.16 0 001.74-1l2.46.99 2-3.46L20.6 14c.23-.65.34-1.32.34-2z' },
    admin: { bg: 'bg-fuchsia-50', fg: 'text-fuchsia-700', path: 'M12 8c-1.657 0-3 1.343-3 3s1.343 3 3 3 3-1.343 3-3-1.343-3-3-3zm8.94 3a7.94 7.94 0 00-.34-2l2.02-1.57-2-3.46-2.46.99a8.16 8.16 0 00-1.74-1L16 1h-4l-.42 2.96a8.16 8.16 0 00-1.74 1l-2.46-.99-2 3.46L7.4 9a8.2 8.2 0 000 4l-2.02 1.57 2 3.46 2.46-.99a8.16 8.16 0 001.74 1L12 21h4l.42-2.96a8.16 8.16 0 001.74-1l2.46.99 2-3.46L20.6 13c.23-.65.34-1.32.34-2z' },
    analytics: { bg: 'bg-indigo-50', fg: 'text-indigo-700', path: 'M5 3v18M19 21H5M9 17V9m4 8V5m4 12v-6' },
    default: { bg: 'bg-gray-100', fg: 'text-gray-700', path: 'M4 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2V6zM14 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V6zM4 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2zM14 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z' },
}

function show(id: string): void { qs(`#${id}`).classList.remove('hidden') }
function hide(id: string): void { qs(`#${id}`).classList.add('hidden') }

function iconSvg(key: string): string {
    const cfg = ICONS[key] || ICONS.default!
    return `
        <div class="${cfg.bg} ${cfg.fg} w-12 h-12 rounded-[14px] flex items-center justify-center mb-3">
            <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="${cfg.path}"/>
            </svg>
        </div>`
}

function getSuiteItems(): { base: SuiteItem[]; admin: SuiteItem[] } {
    const menu = (window.LuminSuiteMenu as unknown as SuiteMenuExt) || {}
    const base = typeof menu.getItems === 'function' ? menu.getItems() : []
    const admin = typeof menu.getAdminItems === 'function' ? menu.getAdminItems() : []
    if (base.length) return { base, admin }

    return {
        base: [
            { key: 'dashboard', href: '/', label: 'Dashboard' },
            { key: 'news', href: '/n', label: 'News' },
            { key: 'explore', href: '/e', label: 'Explore' },
            { key: 'chat', href: '/chat', label: 'Chat' },
            { key: 'notes', href: '/notes', label: 'Notes' },
            { key: 'health', href: '/health', label: 'Health' },
            { key: 'drive', href: '/drive', label: 'Drive' },
            { key: 'blog', href: '/blog', label: 'Blog' },
            { key: 'homepage', href: '/homepage', label: 'Homepage' },
            { key: 'settings', href: '/settings', label: 'Settings' },
        ],
        admin: [
            { key: 'admin', href: '/admin', label: 'Admin' },
        ],
    }
}

function renderTiles(items: SuiteItem[]): void {
    qs('#icon-grid').innerHTML = items.map((item) => `
        <a href="${escHtml(item.href)}" class="tile block bg-white border border-g-border rounded-[18px] p-4 sm:p-5 min-h-[136px] sm:min-h-[150px]">
            ${iconSvg(item.key)}
            <p class="text-sm sm:text-base font-semibold text-g-black">${escHtml(item.label)}</p>
            <p class="text-xs text-g-gray mt-1">Open ${escHtml(item.label)}</p>
        </a>`).join('')
}

function renderLockedActions(items: SuiteItem[]): void {
    const host = qs('#locked-actions')
    host.innerHTML = items.map((item) =>
        `<button type="button" data-key="${escHtml(item.key)}" class="locked-action text-xs sm:text-sm px-3 py-1.5 rounded-full border border-g-border text-g-gray hover:text-g-black hover:border-g-blue transition-colors">${escHtml(item.label)}</button>`,
    ).join('')
    host.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('.locked-action')) show('auth-prompt')
    })
}

async function boot(): Promise<void> {
    const { base, admin } = getSuiteItems()
    let user: CurrentUser | null = null
    try {
        const res = await fetch('/api/auth/me')
        if (res.ok) user = (await res.json()) as CurrentUser
    } catch {
        // guest
    }

    const subtitle = qs('#subtitle')
    if (!user) {
        qs('#header-user-name').textContent = 'Signed out'
        show('guest-auth-links')
        hide('header-user')
        renderTiles(base.filter((x) => x.key === 'news'))
        renderLockedActions(base.filter((x) => x.key !== 'news'))
        subtitle.textContent = 'Signed out. News is available now; login to unlock the full suite.'
        show('restricted-help')
    } else {
        const displayName = user.full_name || user.slug_prefix || 'User'
        qs('#header-user-name').textContent = displayName
        qs('#user-avatar').textContent = displayName.slice(0, 2).toUpperCase()
        qs('#user-handle').textContent = user.slug_prefix ? `@${user.slug_prefix}` : displayName
        hide('guest-auth-links')
        show('header-user')

        const isAdmin = user.is_admin === 1
        renderTiles(isAdmin ? base.concat(admin) : base)
        subtitle.textContent = isAdmin
            ? 'Admin account detected. Full suite shortcuts loaded.'
            : 'Welcome back. Your suite shortcuts are ready.'
    }

    hide('loading')
    show('grid-wrap')
}

qs('#close-prompt').addEventListener('click', () => hide('auth-prompt'))
qs('#auth-prompt').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) hide('auth-prompt')
})

void boot()
