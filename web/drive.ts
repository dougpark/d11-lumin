import { marked } from 'marked'
import { api, apiError } from './lib/api.ts'
import { escHtml, qs } from './lib/dom.ts'
import { applyUserToHeader, initSuiteMenu, requireUser, type CurrentUser } from './lib/session.ts'

// ── Types ─────────────────────────────────────────────────────────────────────

type DriveItem = {
    source?: 'drive' | 'attachment' | 'virtual'
    drive_item_id: number | null
    attachment_id: number | null
    attachment_slug?: string | null
    parent_id?: number | null
    kind: 'folder' | 'file'
    display_name: string
    content_type?: string | null
    size?: number | null
    created_at?: string | null
    updated_at?: string | null
    file_last_modified?: string | null
    note_ref_count?: number
    virtual_key?: string
}

type DriveInfoNoteRef = {
    note_id: number
    title?: string | null
    channel_name?: string | null
}

type DriveAttachmentInfo = {
    attachment_id: number
    attachment_slug: string
    filename: string
    content_type: string
    size: number
    file_last_modified: string | null
    created_at: string
    summary: string
    ai_summary: string
    tag_list: string[]
    ai_tags: string[]
    note_ref_count: number
    drive_item_id: number | null
    drive_display_name: string | null
    drive_path?: string | null
    notes: DriveInfoNoteRef[]
}

type UploadEntry = {
    id: string
    name: string
    progress: number
    status: 'uploading' | 'done' | 'error'
    error?: string
}

type Crumb = { id: number | null; name: string }
type SortField = 'name' | 'size' | 'modified'
type SortDir = 'asc' | 'desc'

// ── State ─────────────────────────────────────────────────────────────────────

const state = {
    user: null as CurrentUser | null,
    mode: 'drive' as 'drive' | 'attachments',
    parentId: null as number | null,
    path: [{ id: null, name: 'My Drive' }] as Crumb[],
    searchQuery: '',
    items: [] as DriveItem[],
    sortField: 'name' as SortField,
    sortDir: 'asc' as SortDir,
    selectedItem: null as DriveItem | null,
    inspectorInfo: null as DriveAttachmentInfo | null,
    inspectorLoading: false,
    uploads: [] as UploadEntry[],
    renameTargetId: null as number | null,
    moveTargetItem: null as DriveItem | null,
    moveDestinations: [] as DriveItem[],
    viewerItem: null as DriveItem | null,
}

let searchTimer: ReturnType<typeof setTimeout> | null = null
let moveSearchTimer: ReturnType<typeof setTimeout> | null = null

// ── Helpers ───────────────────────────────────────────────────────────────────

const el = <T extends HTMLElement>(sel: string) => qs(sel) as T

function formatBytes(bytes: number | null | undefined): string {
    if (bytes === null || bytes === undefined || Number.isNaN(bytes)) return '—'
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function getItemModified(item: DriveItem): string {
    return item.file_last_modified || item.updated_at || item.created_at || ''
}

function formatDate(iso: string | null | undefined): string {
    if (!iso) return '—'
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return '—'
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

function setStatus(text: string): void {
    el<HTMLElement>('#status-text').textContent = text
}

function isImage(ct?: string | null): boolean {
    return Boolean(ct && ct.toLowerCase().startsWith('image/'))
}

function isInlineSafeImage(ct?: string | null): boolean {
    const base = (ct || '').split(';')[0]?.toLowerCase().trim() ?? ''
    return base === 'image/png' || base === 'image/jpeg' || base === 'image/webp' || base === 'image/gif' || base === 'image/avif'
}

function isAudio(ct?: string | null): boolean {
    return Boolean(ct && ct.toLowerCase().startsWith('audio/'))
}

function isPdf(ct?: string | null): boolean {
    return Boolean(ct && ct.toLowerCase().includes('pdf'))
}

function isVideo(ct?: string | null): boolean {
    return Boolean(ct && ct.toLowerCase().startsWith('video/'))
}

function isMarkdown(ct?: string | null, name?: string | null): boolean {
    const c = (ct || '').toLowerCase()
    const n = (name || '').toLowerCase()
    return c.includes('markdown') || n.endsWith('.md') || n.endsWith('.markdown')
}

function isTextPreviewable(ct?: string | null, name?: string | null): boolean {
    const c = (ct || '').toLowerCase()
    const n = (name || '').toLowerCase()
    if (c.startsWith('text/') || c.includes('json') || c.includes('xml') || c.includes('javascript') || c.includes('yaml')) {
        return true
    }
    return /\.(txt|md|json|js|ts|tsx|jsx|css|html|xml|yml|yaml|sql|sh|py|csv|log|toml|ini|env)$/i.test(n)
}

function fileIconSvg(item: DriveItem): string {
    if (item.kind === 'folder') {
        return `<span class="w-9 h-9 rounded-[10px] bg-blue-50 text-g-blue flex items-center justify-center flex-shrink-0">
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"
                    d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" />
            </svg></span>`
    }
    const ct = item.content_type || ''
    if (isImage(ct)) {
        return `<span class="w-9 h-9 rounded-[10px] bg-emerald-50 text-emerald-600 flex items-center justify-center flex-shrink-0">
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <rect x="3" y="3" width="18" height="18" rx="2" stroke-width="1.8"/>
                <circle cx="8.5" cy="8.5" r="1.5" fill="currentColor"/>
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M21 15l-5-5L5 21"/>
            </svg></span>`
    }
    if (isAudio(ct)) {
        return `<span class="w-9 h-9 rounded-[10px] bg-purple-50 text-purple-600 flex items-center justify-center flex-shrink-0">
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"
                    d="M9 18V5l12-2v13M9 18a3 3 0 11-6 0 3 3 0 016 0zm12-2a3 3 0 11-6 0 3 3 0 016 0z"/>
            </svg></span>`
    }
    if (isPdf(ct)) {
        return `<span class="w-9 h-9 rounded-[10px] bg-red-50 text-red-500 flex items-center justify-center flex-shrink-0">
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"
                    d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z"/>
            </svg></span>`
    }
    return `<span class="w-9 h-9 rounded-[10px] bg-[#F3F4F6] text-g-gray flex items-center justify-center flex-shrink-0">
        <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"
                d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/>
        </svg></span>`
}

function itemKey(item: DriveItem): string {
    if (item.drive_item_id) return `d:${item.drive_item_id}`
    if (item.attachment_id) return `a:${item.attachment_id}`
    return `v:${item.virtual_key || item.display_name}`
}

function isSameItem(a: DriveItem | null, b: DriveItem | null): boolean {
    if (!a || !b) return false
    return itemKey(a) === itemKey(b)
}

function getSortedItems(): DriveItem[] {
    const isRootDrive = state.mode === 'drive' && state.parentId === null && !state.searchQuery
    const base = isRootDrive
        ? state.items.filter((i) => !(i.kind === 'folder' && i.virtual_key === 'attachments'))
        : [...state.items]

    const mult = state.sortDir === 'asc' ? 1 : -1
    return base.sort((a, b) => {
        // Keep folders grouped above files
        if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1
        if (state.sortField === 'size') {
            return ((a.size ?? 0) - (b.size ?? 0)) * mult
        }
        if (state.sortField === 'modified') {
            return getItemModified(a).localeCompare(getItemModified(b)) * mult
        }
        return a.display_name.localeCompare(b.display_name, undefined, { sensitivity: 'base' }) * mult
    })
}

// ── Rendering: Mode, Breadcrumbs, Sort ────────────────────────────────────────

function renderModeAndCrumbs(): void {
    const isDrive = state.mode === 'drive'
    el('#btn-mode-drive').className = isDrive
        ? 'px-3 py-1.5 rounded-full font-semibold bg-white text-g-black shadow-xs transition-colors'
        : 'px-3 py-1.5 rounded-full font-semibold text-g-gray hover:text-g-black transition-colors'
    el('#btn-mode-attachments').className = !isDrive
        ? 'px-3 py-1.5 rounded-full font-semibold bg-white text-g-black shadow-xs transition-colors'
        : 'px-3 py-1.5 rounded-full font-semibold text-g-gray hover:text-g-black transition-colors'

    el('#btn-new-folder').classList.toggle('hidden', !isDrive)
    el('#btn-up').classList.toggle('hidden', !isDrive || state.path.length <= 1 || Boolean(state.searchQuery))

    const nav = el<HTMLElement>('#breadcrumbs')
    if (state.searchQuery) {
        const scopeLabel = isDrive ? 'My Drive' : 'Attachments'
        nav.innerHTML = `<span class="font-medium text-g-black">Search in ${scopeLabel}: “${escHtml(state.searchQuery)}”</span>`
        return
    }
    if (!isDrive) {
        nav.innerHTML = '<span class="font-medium text-g-black">Note Attachments</span>'
        return
    }

    nav.innerHTML = state.path.map((c, idx) => {
        const isLast = idx === state.path.length - 1
        const sep = idx > 0 ? '<span class="text-g-gray/50 mx-0.5">/</span>' : ''
        if (isLast) return `${sep}<span class="font-semibold text-g-black">${escHtml(c.name)}</span>`
        return `${sep}<button type="button" data-crumb-idx="${idx}" class="hover:text-g-blue hover:underline">${escHtml(c.name)}</button>`
    }).join('')
}

function renderSortIndicators(): void {
    document.querySelectorAll<HTMLElement>('[data-sort-indicator]').forEach((span) => {
        const col = span.dataset.sortIndicator as SortField
        span.textContent = col === state.sortField ? (state.sortDir === 'asc' ? '▲' : '▼') : ''
    })
    el<HTMLSelectElement>('#mobile-sort').value = `${state.sortField}:${state.sortDir}`
}

function renderUploadQueue(): void {
    const host = el<HTMLElement>('#upload-queue')
    if (!state.uploads.length) {
        host.classList.add('hidden')
        host.innerHTML = ''
        return
    }
    host.classList.remove('hidden')
    host.innerHTML = state.uploads.map((u) => `
        <div class="space-y-1">
            <div class="flex items-center justify-between gap-2 text-xs">
                <span class="font-medium text-g-black truncate">${escHtml(u.name)}</span>
                <span class="${u.status === 'error' ? 'text-red-500' : u.status === 'done' ? 'text-emerald-600' : 'text-g-blue'} flex-shrink-0">
                    ${u.status === 'error' ? escHtml(u.error || 'Failed') : u.status === 'done' ? 'Uploaded' : `${u.progress}%`}
                </span>
            </div>
            <div class="h-1.5 bg-[#F3F4F6] rounded-full overflow-hidden">
                <div class="h-full transition-all ${u.status === 'error' ? 'bg-red-400' : u.status === 'done' ? 'bg-emerald-500' : 'bg-g-blue'}"
                    style="width:${u.progress}%"></div>
            </div>
        </div>
    `).join('')
}

// ── Rendering: Responsive File List (Mobile Cards + Desktop Table) ────────────

function renderItems(): void {
    const items = getSortedItems()
    const host = el<HTMLElement>('#items-list')
    setStatus(`${items.length} item${items.length === 1 ? '' : 's'}`)

    if (items.length === 0) {
        host.innerHTML = `
            <div class="text-center py-16 px-6 text-g-gray">
                <p class="text-sm font-semibold text-g-black">${state.searchQuery ? 'No matching files' : 'This folder is empty'}</p>
                <p class="text-xs mt-1">${state.searchQuery ? 'Try another filename or tag.' : 'Tap Upload or drag and drop files here.'}</p>
            </div>`
        return
    }

    host.innerHTML = items.map((item) => {
        const key = itemKey(item)
        const isFolder = item.kind === 'folder'
        const selected = isSameItem(state.selectedItem, item)
        const sizeLabel = isFolder ? 'Folder' : formatBytes(item.size)
        const dateLabel = formatDate(getItemModified(item))
        const noteRefs = Number(item.note_ref_count || 0)
        const noteBadge = !isFolder && noteRefs > 0
            ? `<span class="inline-flex items-center gap-0.5 text-[11px] font-medium px-1.5 py-0.5 rounded-full bg-blue-50 text-g-blue" title="Attached to ${noteRefs} note${noteRefs === 1 ? '' : 's'}">📎 ${noteRefs}</span>`
            : ''

        const primaryActionBtn = !isFolder && (item.drive_item_id || item.attachment_slug)
            ? `<button type="button" data-quick-view="${escHtml(key)}"
                    class="hidden md:inline-flex text-xs font-medium text-g-blue hover:bg-blue-50 px-2.5 py-1 rounded-full transition-colors">
                    ${isAudio(item.content_type) ? 'Play' : 'View'}
               </button>`
            : ''

        return `
            <div data-item-row="${escHtml(key)}"
                class="group px-3.5 sm:px-5 py-3 transition-colors cursor-pointer ${selected ? 'bg-blue-50/60' : 'hover:bg-[#FAFAFA]'}">

                <!-- Mobile Card Layout (< md): full readable filename, never crammed -->
                <div class="flex md:hidden items-start gap-3">
                    ${fileIconSvg(item)}
                    <div class="flex-1 min-w-0">
                        <p class="text-sm font-medium text-g-black leading-snug break-words line-clamp-2">${escHtml(item.display_name)}</p>
                        <div class="flex items-center flex-wrap gap-x-2 gap-y-1 mt-1 text-xs text-g-gray">
                            <span>${escHtml(sizeLabel)}</span>
                            <span class="text-g-border">•</span>
                            <span>${escHtml(dateLabel)}</span>
                            ${noteBadge}
                        </div>
                    </div>
                    <button type="button" data-open-menu="${escHtml(key)}" aria-label="File actions"
                        class="flex-shrink-0 p-2 -mr-1 rounded-full text-g-gray hover:text-g-black hover:bg-gray-100">
                        <svg class="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
                            <path d="M10 6a2 2 0 110-4 2 2 0 010 4zm0 6a2 2 0 110-4 2 2 0 010 4zm0 6a2 2 0 110-4 2 2 0 010 4z" />
                        </svg>
                    </button>
                </div>

                <!-- Desktop Table Row (md+) -->
                <div class="hidden md:grid md:grid-cols-[minmax(0,1fr)_96px_136px_112px] gap-3 items-center">
                    <div class="flex items-center gap-3 min-w-0">
                        ${fileIconSvg(item)}
                        <div class="min-w-0 flex-1">
                            <div class="flex items-center gap-2 min-w-0">
                                <p class="text-sm font-medium text-g-black truncate">${escHtml(item.display_name)}</p>
                                ${noteBadge}
                            </div>
                            ${!isFolder && item.content_type ? `<p class="text-xs text-g-gray truncate">${escHtml(item.content_type)}</p>` : ''}
                        </div>
                    </div>
                    <div class="text-xs text-g-gray text-right tabular-nums">${escHtml(sizeLabel)}</div>
                    <div class="text-xs text-g-gray text-right tabular-nums">${escHtml(dateLabel)}</div>
                    <div class="flex items-center justify-end gap-1">
                        ${primaryActionBtn}
                        <button type="button" data-open-menu="${escHtml(key)}" aria-label="File actions"
                            class="p-1.5 rounded-full text-g-gray hover:text-g-black hover:bg-gray-100 transition-colors">
                            <svg class="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
                                <path d="M10 6a2 2 0 110-4 2 2 0 010 4zm0 6a2 2 0 110-4 2 2 0 010 4zm0 6a2 2 0 110-4 2 2 0 010 4z" />
                            </svg>
                        </button>
                    </div>
                </div>
            </div>`
    }).join('')
}

// ── Rendering: Inspector Panel ────────────────────────────────────────────────

function renderInspector(): void {
    const panel = el<HTMLElement>('#inspector-panel')
    const body = el<HTMLElement>('#inspector-body')

    if (!state.selectedItem) {
        panel.classList.add('hidden')
        return
    }
    panel.classList.remove('hidden')

    if (state.inspectorLoading || !state.inspectorInfo) {
        body.innerHTML = `
            <div class="flex items-center justify-center py-12 gap-2.5 text-g-gray text-xs">
                <div class="spinner"></div>
                <span>Loading file details…</span>
            </div>`
        return
    }

    const info = state.inspectorInfo
    const tags = info.tag_list || []
    const aiTags = info.ai_tags || []
    const canPreview = Boolean(info.drive_item_id || info.attachment_slug)

    body.innerHTML = `
        <div class="flex items-center gap-2 flex-wrap">
            ${canPreview ? `
                <button type="button" id="insp-btn-view"
                    class="flex-1 text-xs font-semibold bg-g-blue hover:bg-blue-600 text-white px-4 py-2 rounded-full transition-colors">
                    ${isAudio(info.content_type) ? 'Play Audio' : 'Preview'}
                </button>
                <button type="button" id="insp-btn-download"
                    class="flex-1 text-xs font-semibold bg-white border border-g-border hover:border-g-blue text-g-black px-4 py-2 rounded-full transition-colors">
                    Download
                </button>` : ''}
        </div>

        <!-- Editable Filename -->
        <div>
            <label class="block text-[11px] font-semibold uppercase tracking-wider text-g-gray mb-1">Filename</label>
            <input id="insp-filename" type="text" value="${escHtml(info.filename)}"
                class="w-full border border-g-border rounded-[10px] px-3 py-2 text-sm text-g-black focus:outline-none focus:border-g-blue">
            ${info.drive_path ? `<p class="mt-1.5 text-[11px] text-g-gray truncate" title="${escHtml(info.drive_path)}">📁 ${escHtml(info.drive_path)}</p>` : ''}
        </div>

        <!-- Meta -->
        <dl class="grid grid-cols-2 gap-2 text-xs bg-[#FAFAFA] border border-g-border/70 rounded-[12px] p-3">
            <div><dt class="text-g-gray">Size</dt><dd class="font-medium text-g-black">${escHtml(formatBytes(info.size))}</dd></div>
            <div><dt class="text-g-gray">Modified</dt><dd class="font-medium text-g-black">${escHtml(formatDate(info.file_last_modified || info.created_at))}</dd></div>
            <div class="col-span-2"><dt class="text-g-gray">Type</dt><dd class="font-medium text-g-black truncate">${escHtml(info.content_type || 'Unknown')}</dd></div>
        </dl>

        <!-- Editable Summary -->
        <div>
            <label class="block text-[11px] font-semibold uppercase tracking-wider text-g-gray mb-1">Summary</label>
            <textarea id="insp-summary" rows="3" placeholder="Add a short description…"
                class="w-full border border-g-border rounded-[10px] px-3 py-2 text-xs text-g-black resize-none focus:outline-none focus:border-g-blue">${escHtml(info.summary || '')}</textarea>
        </div>

        <!-- Editable Tags -->
        <div>
            <label class="block text-[11px] font-semibold uppercase tracking-wider text-g-gray mb-1.5">Tags</label>
            <div id="insp-tags-wrap" class="flex flex-wrap gap-1.5 mb-2">
                ${tags.map((t) => `
                    <span class="inline-flex items-center gap-1 text-xs bg-blue-50 text-g-blue px-2.5 py-0.5 rounded-full border border-blue-100">
                        #${escHtml(t)}
                        <button type="button" data-remove-tag="${escHtml(t)}" class="hover:text-red-500 ml-0.5">×</button>
                    </span>`).join('') || '<span class="text-xs text-g-gray">No tags yet.</span>'}
            </div>
            <div class="flex gap-1.5">
                <input id="insp-tag-input" type="text" placeholder="Add tag…"
                    class="flex-1 border border-g-border rounded-full px-3 py-1.5 text-xs focus:outline-none focus:border-g-blue">
                <button id="insp-btn-add-tag" type="button"
                    class="text-xs font-medium bg-white border border-g-border hover:border-g-blue px-3 py-1.5 rounded-full">Add</button>
            </div>
        </div>

        <button id="insp-btn-save" type="button"
            class="w-full text-xs font-semibold bg-white border border-g-blue text-g-blue hover:bg-g-blue hover:text-white py-2 rounded-full transition-colors">
            Save Changes
        </button>

        ${info.ai_summary || aiTags.length ? `
            <div class="border-t border-g-border pt-3 space-y-2">
                <p class="text-[11px] font-semibold uppercase tracking-wider text-purple-700">✦ AI Insights</p>
                ${info.ai_summary ? `<p class="text-xs text-g-gray leading-relaxed whitespace-pre-line">${escHtml(info.ai_summary)}</p>` : ''}
                ${aiTags.length ? `<div class="flex flex-wrap gap-1">${aiTags.map((t) => `<span class="text-[11px] px-2 py-0.5 rounded-full bg-purple-50 text-purple-700 border border-purple-100">#${escHtml(t)}</span>`).join('')}</div>` : ''}
            </div>` : ''}

        ${info.notes?.length ? `
            <div class="border-t border-g-border pt-3 space-y-1.5">
                <p class="text-[11px] font-semibold uppercase tracking-wider text-g-gray">Linked Notes</p>
                ${info.notes.map((n) => `
                    <a href="/notes?noteId=${n.note_id}"
                        class="block text-xs text-g-blue hover:underline truncate">
                        📝 ${escHtml(n.title || `Note #${n.note_id}`)}
                    </a>`).join('')}
            </div>` : ''}
    `
}

// ── Data Loading ──────────────────────────────────────────────────────────────

async function loadItems(): Promise<void> {
    if (state.searchQuery) {
        const res = await api('GET', `/api/drive/search?q=${encodeURIComponent(state.searchQuery)}&scope=${encodeURIComponent(state.mode)}`)
        if (!res.ok) throw new Error(await apiError(res))
        const { data } = (await res.json()) as { data: DriveItem[] }
        state.items = data || []
    } else {
        const parentParam = state.mode === 'attachments'
            ? 'attachments'
            : state.parentId === null
                ? 'root'
                : String(state.parentId)
        const res = await api('GET', `/api/drive/tree?parent_id=${encodeURIComponent(parentParam)}`)
        if (!res.ok) throw new Error(await apiError(res))
        const { data } = (await res.json()) as { data: DriveItem[] }
        state.items = data || []
    }
    renderModeAndCrumbs()
    renderSortIndicators()
    renderItems()
}

async function openInspector(item: DriveItem): Promise<void> {
    if (item.kind !== 'file') return
    state.selectedItem = item
    state.inspectorLoading = true
    state.inspectorInfo = null
    renderItems()
    renderInspector()

    const endpoint = item.drive_item_id
        ? `/api/drive/items/${item.drive_item_id}/info`
        : item.attachment_id
            ? `/api/drive/attachments/${item.attachment_id}/info`
            : null
    if (!endpoint) {
        state.inspectorLoading = false
        return
    }

    try {
        const res = await api('GET', endpoint)
        if (!res.ok) throw new Error(await apiError(res))
        const { data } = (await res.json()) as { data: DriveAttachmentInfo }
        state.inspectorInfo = data
    } catch (err) {
        alert(err instanceof Error ? err.message : 'Could not load file details')
        state.selectedItem = null
    } finally {
        state.inspectorLoading = false
        renderInspector()
    }
}

async function patchInspector(patch: { filename?: string; summary?: string; tag_list?: string[] }): Promise<void> {
    const item = state.selectedItem
    if (!item) return
    const endpoint = item.drive_item_id
        ? `/api/drive/items/${item.drive_item_id}/inspector`
        : item.attachment_id
            ? `/api/drive/attachments/${item.attachment_id}/inspector`
            : null
    if (!endpoint) return

    const statusEl = el<HTMLElement>('#inspector-status')
    statusEl.textContent = 'Saving…'
    statusEl.classList.remove('hidden')

    const res = await api('PATCH', endpoint, patch)
    if (!res.ok) {
        statusEl.textContent = await apiError(res)
        return
    }
    const { data } = (await res.json()) as { data: DriveAttachmentInfo }
    state.inspectorInfo = data
    if (patch.filename) {
        item.display_name = data.drive_display_name || data.filename
    }
    renderItems()
    renderInspector()
    statusEl.textContent = 'Saved'
    setTimeout(() => statusEl.classList.add('hidden'), 1800)
}

// ── File Actions (View, Play, Download, Rename, Move, Delete) ─────────────────

async function getSignedUrls(driveItemId: number): Promise<{ url: string; inline_url: string; filename: string } | null> {
    const res = await api('GET', `/api/drive/items/${driveItemId}/download`)
    if (!res.ok) {
        alert(await apiError(res))
        return null
    }
    const { data } = (await res.json()) as { data: { url: string; inline_url: string; filename: string } }
    return data
}

async function getItemUrls(item: DriveItem): Promise<{ url: string; inline_url: string; filename: string } | null> {
    if (item.drive_item_id) {
        return getSignedUrls(item.drive_item_id)
    }
    if (item.attachment_slug) {
        const base = `/api/notes/attachments/p/${encodeURIComponent(item.attachment_slug)}`
        return {
            url: base,
            inline_url: `${base}?inline=1`,
            filename: item.display_name,
        }
    }
    return null
}

async function downloadItem(item: DriveItem): Promise<void> {
    const urls = await getItemUrls(item)
    if (!urls) return
    const a = document.createElement('a')
    a.href = urls.url
    a.download = urls.filename
    document.body.appendChild(a)
    a.click()
    a.remove()
}

const MAX_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024

function closeViewer(): void {
    state.viewerItem = null
    el('#viewer-body').innerHTML = ''
    el('#modal-viewer').classList.add('hidden')
}

function getViewerSiblings(): DriveItem[] {
    return getSortedItems().filter((it) => it.kind === 'file' && Boolean(it.drive_item_id || it.attachment_slug))
}

function updateViewerNav(): void {
    const prevBtn = el<HTMLButtonElement>('#viewer-prev')
    const nextBtn = el<HTMLButtonElement>('#viewer-next')
    const siblings = getViewerSiblings()
    const idx = state.viewerItem ? siblings.findIndex((it) => isSameItem(it, state.viewerItem)) : -1
    const showNav = siblings.length > 1 && idx !== -1
    prevBtn.classList.toggle('hidden', !showNav)
    nextBtn.classList.toggle('hidden', !showNav)
    if (showNav) {
        prevBtn.disabled = idx <= 0
        nextBtn.disabled = idx >= siblings.length - 1
        prevBtn.classList.toggle('opacity-40', prevBtn.disabled)
        nextBtn.classList.toggle('opacity-40', nextBtn.disabled)
    }
}

async function stepViewer(delta: -1 | 1): Promise<void> {
    if (!state.viewerItem) return
    const siblings = getViewerSiblings()
    const idx = siblings.findIndex((it) => isSameItem(it, state.viewerItem))
    const next = siblings[idx + delta]
    if (next) await viewItem(next)
}

function renderUnsupportedPreview(
    bodyEl: HTMLElement,
    item: DriveItem,
    urls: { url: string; filename: string },
    message = 'Preview is not supported for this file type.',
): void {
    const typeLabel = item.content_type || 'Unknown file type'
    const sizeLabel = formatBytes(item.size)
    bodyEl.innerHTML = `
        <div class="m-auto w-full max-w-md bg-white border border-g-border rounded-[16px] p-6 sm:p-8 text-center shadow-xs">
            <div class="w-12 h-12 mx-auto mb-3 rounded-[14px] bg-gray-100 text-g-gray flex items-center justify-center">
                <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"
                        d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
                </svg>
            </div>
            <p class="text-sm font-semibold text-g-black break-words">${escHtml(item.display_name)}</p>
            <p class="text-xs text-g-gray mt-1">${escHtml(typeLabel)} · ${escHtml(sizeLabel)}</p>
            <p class="text-xs text-g-gray mt-4">${escHtml(message)}</p>
            <a href="${escHtml(urls.url)}" download="${escHtml(urls.filename)}"
                class="inline-flex items-center gap-2 mt-5 text-xs font-semibold bg-g-blue hover:bg-blue-600 text-white px-5 py-2.5 rounded-full transition-colors">
                Download File
            </a>
        </div>`
}

async function viewItem(item: DriveItem): Promise<void> {
    if (item.kind === 'folder') {
        if (item.virtual_key === 'attachments') {
            state.mode = 'attachments'
            state.searchQuery = ''
            el<HTMLInputElement>('#drive-search').value = ''
            await loadItems()
            return
        }
        if (item.drive_item_id) {
            state.parentId = item.drive_item_id
            state.path.push({ id: item.drive_item_id, name: item.display_name })
            state.searchQuery = ''
            el<HTMLInputElement>('#drive-search').value = ''
            await loadItems()
        }
        return
    }

    if (!item.drive_item_id && !item.attachment_slug) {
        await openInspector(item)
        return
    }

    const urls = await getItemUrls(item)
    if (!urls) return

    const modal = el<HTMLElement>('#modal-viewer')
    const titleEl = el<HTMLElement>('#viewer-title')
    const metaEl = el<HTMLElement>('#viewer-meta')
    const bodyEl = el<HTMLElement>('#viewer-body')
    const rawLink = el<HTMLAnchorElement>('#viewer-open-raw')
    const downloadLink = el<HTMLAnchorElement>('#viewer-download')

    state.viewerItem = item
    titleEl.textContent = item.display_name
    metaEl.textContent = [item.content_type || 'File', formatBytes(item.size)].join(' · ')
    downloadLink.href = urls.url
    downloadLink.download = urls.filename
    rawLink.classList.add('hidden')
    updateViewerNav()
    modal.classList.remove('hidden')

    if (isInlineSafeImage(item.content_type)) {
        rawLink.href = urls.inline_url
        rawLink.classList.remove('hidden')
        bodyEl.innerHTML = `<div class="m-auto flex items-center justify-center w-full">
            <img id="viewer-img" src="${escHtml(urls.inline_url)}" alt="${escHtml(item.display_name)}"
                class="max-h-[78dvh] max-w-full rounded-[12px] object-contain shadow-xs bg-white">
        </div>`
        el<HTMLImageElement>('#viewer-img').addEventListener('error', () => {
            renderUnsupportedPreview(bodyEl, item, urls, 'Your browser could not display this image format inline.')
        })
        return
    }

    if (isPdf(item.content_type)) {
        rawLink.href = urls.inline_url
        rawLink.classList.remove('hidden')
        bodyEl.innerHTML = `
            <iframe src="${escHtml(urls.inline_url)}" title="${escHtml(item.display_name)}"
                class="w-full h-[76dvh] rounded-[12px] border border-g-border bg-white"></iframe>
            <p class="text-[11px] text-g-gray text-center mt-2">
                On mobile browsers, tap <a href="${escHtml(urls.inline_url)}" target="_blank" rel="noopener noreferrer" class="text-g-blue hover:underline">Open ↗</a> for full multi-page PDF viewing.
            </p>`
        return
    }

    if (isVideo(item.content_type)) {
        rawLink.href = urls.inline_url
        rawLink.classList.remove('hidden')
        bodyEl.innerHTML = `<div class="m-auto flex items-center justify-center w-full">
            <video id="viewer-video" controls playsinline src="${escHtml(urls.inline_url)}"
                class="max-h-[78dvh] max-w-full rounded-[12px] bg-black shadow-xs"></video>
        </div>`
        el<HTMLVideoElement>('#viewer-video').addEventListener('error', () => {
            renderUnsupportedPreview(bodyEl, item, urls, 'Your browser could not play this video format inline.')
        })
        return
    }

    if (isAudio(item.content_type)) {
        rawLink.href = urls.inline_url
        rawLink.classList.remove('hidden')
        bodyEl.innerHTML = `
            <div class="m-auto w-full max-w-md bg-white border border-g-border rounded-[16px] p-6 text-center shadow-xs">
                <p class="text-sm font-semibold text-g-black break-words mb-4">${escHtml(item.display_name)}</p>
                <audio controls autoplay src="${escHtml(urls.inline_url)}" class="w-full"></audio>
            </div>`
        return
    }

    if (isMarkdown(item.content_type, item.display_name)) {
        if ((item.size ?? 0) > MAX_TEXT_PREVIEW_BYTES) {
            renderUnsupportedPreview(bodyEl, item, urls, 'This file is too large to preview inline.')
            return
        }
        bodyEl.innerHTML = '<p class="text-xs text-g-gray m-auto">Loading preview…</p>'
        const text = await fetch(urls.inline_url).then((r) => r.text())
        if (!isSameItem(state.viewerItem, item)) return
        const html = marked.parse(text, { breaks: true, gfm: true })
        bodyEl.innerHTML = `<div class="markdown-body bg-white border border-g-border rounded-[12px] p-5">${typeof html === 'string' ? html : ''}</div>`
        return
    }

    if (isTextPreviewable(item.content_type, item.display_name)) {
        if ((item.size ?? 0) > MAX_TEXT_PREVIEW_BYTES) {
            renderUnsupportedPreview(bodyEl, item, urls, 'This file is too large to preview inline.')
            return
        }
        bodyEl.innerHTML = '<p class="text-xs text-g-gray m-auto">Loading file…</p>'
        const text = await fetch(urls.inline_url).then((r) => r.text())
        if (!isSameItem(state.viewerItem, item)) return
        bodyEl.innerHTML = `<pre class="text-xs font-mono text-g-black bg-white border border-g-border rounded-[12px] p-4 overflow-x-auto whitespace-pre-wrap break-words">${escHtml(text)}</pre>`
        return
    }

    renderUnsupportedPreview(bodyEl, item, urls)
}

async function deleteItem(item: DriveItem): Promise<void> {
    if (!item.drive_item_id) return
    const prompt = item.kind === 'folder'
        ? `Delete folder "${item.display_name}" and all subfolders and files inside it? (Files still attached to Notes will be preserved in Notes.)`
        : `Delete "${item.display_name}"?`
    if (!confirm(prompt)) return
    const res = await api('DELETE', `/api/drive/items/${item.drive_item_id}`)
    if (!res.ok) { alert(await apiError(res)); return }
    if (isSameItem(state.selectedItem, item)) {
        state.selectedItem = null
        state.inspectorInfo = null
        renderInspector()
    }
    await loadItems()
}

// ── Action Sheet (Mobile Bottom Sheet / Desktop Modal) ────────────────────────

function openActionSheet(item: DriveItem): void {
    el<HTMLElement>('#action-sheet-title').textContent = item.display_name
    const list = el<HTMLElement>('#action-sheet-list')
    const isFolder = item.kind === 'folder'
    const hasDriveId = Boolean(item.drive_item_id)
    const canView = Boolean(item.drive_item_id || item.attachment_slug)

    const actions: Array<{ id: string; label: string; danger?: boolean }> = []
    if (isFolder) {
        actions.push({ id: 'view', label: 'Open folder' })
    } else {
        if (canView) actions.push({ id: 'view', label: isAudio(item.content_type) ? 'Play audio' : 'View / Preview' })
        actions.push({ id: 'info', label: 'Details, tags & summary' })
        if (canView) actions.push({ id: 'download', label: 'Download' })
    }
    if (hasDriveId && item.source !== 'virtual') {
        actions.push({ id: 'rename', label: 'Rename' })
        actions.push({ id: 'move', label: 'Move to folder…' })
        actions.push({ id: 'delete', label: 'Delete', danger: true })
    }

    list.innerHTML = actions.map((a) => `
        <button type="button" data-sheet-action="${a.id}" data-sheet-key="${escHtml(itemKey(item))}"
            class="w-full text-left px-5 py-3.5 text-sm font-medium transition-colors hover:bg-[#F8F9FA] ${a.danger ? 'text-red-500' : 'text-g-black'}">
            ${escHtml(a.label)}
        </button>`).join('')

    el<HTMLElement>('#action-sheet-scrim').classList.remove('hidden')
}

function closeActionSheet(): void {
    el<HTMLElement>('#action-sheet-scrim').classList.add('hidden')
}

// ── Move Modal ────────────────────────────────────────────────────────────────

async function loadMoveDestinations(query = ''): Promise<void> {
    const list = el<HTMLElement>('#move-dest-list')
    list.innerHTML = '<p class="text-xs text-g-gray py-6 text-center">Loading folders…</p>'

    const endpoint = query.trim()
        ? `/api/drive/search?q=${encodeURIComponent(query.trim())}`
        : '/api/drive/tree?parent_id=root'
    const res = await api('GET', endpoint)
    if (!res.ok) {
        list.innerHTML = `<p class="text-xs text-red-500 py-6 text-center">${escHtml(await apiError(res))}</p>`
        return
    }
    const { data } = (await res.json()) as { data: DriveItem[] }
    const folders = (data || []).filter((i) =>
        i.kind === 'folder' && i.source !== 'virtual' && i.drive_item_id !== state.moveTargetItem?.drive_item_id,
    )
    state.moveDestinations = folders

    const rows = [
        `<button type="button" data-move-dest="root"
            class="w-full text-left px-3.5 py-2.5 rounded-[10px] border border-g-border hover:border-g-blue text-sm font-medium text-g-black">
            📁 My Drive (Root)
        </button>`,
        ...folders.map((f) => `
            <button type="button" data-move-dest="${f.drive_item_id}"
                class="w-full text-left px-3.5 py-2.5 rounded-[10px] border border-g-border hover:border-g-blue text-sm font-medium text-g-black truncate">
                📁 ${escHtml(f.display_name)}
            </button>`),
    ]
    list.innerHTML = rows.join('')
}

// ── Multi-File Upload (XHR with progress) ─────────────────────────────────────

async function uploadFiles(files: FileList | File[]): Promise<void> {
    if (!files.length) return
    const targetParent = state.mode === 'drive' && state.parentId !== null ? String(state.parentId) : 'root'

    for (const file of Array.from(files)) {
        const entry: UploadEntry = {
            id: crypto.randomUUID(),
            name: file.name,
            progress: 0,
            status: 'uploading',
        }
        state.uploads.push(entry)
        renderUploadQueue()

        await new Promise<void>((resolve) => {
            const form = new FormData()
            form.append('file', file)
            form.append('parent_id', targetParent)
            if (file.lastModified) form.append('fileLastModified', String(file.lastModified))

            const xhr = new XMLHttpRequest()
            xhr.open('POST', '/api/drive/files')
            xhr.upload.onprogress = (ev) => {
                if (!ev.lengthComputable) return
                entry.progress = Math.round((ev.loaded / ev.total) * 100)
                renderUploadQueue()
            }
            xhr.onload = () => {
                if (xhr.status >= 200 && xhr.status < 300) {
                    entry.progress = 100
                    entry.status = 'done'
                } else {
                    entry.status = 'error'
                    try {
                        const err = JSON.parse(xhr.responseText) as { error?: string }
                        entry.error = err.error || `HTTP ${xhr.status}`
                    } catch {
                        entry.error = `HTTP ${xhr.status}`
                    }
                }
                renderUploadQueue()
                resolve()
            }
            xhr.onerror = () => {
                entry.status = 'error'
                entry.error = 'Network error'
                renderUploadQueue()
                resolve()
            }
            xhr.send(form)
        })
    }

    await loadItems()
    setTimeout(() => {
        state.uploads = state.uploads.filter((u) => u.status === 'uploading')
        renderUploadQueue()
    }, 3000)
}

// ── Event Wiring ──────────────────────────────────────────────────────────────

function findItemByKey(key: string): DriveItem | undefined {
    return state.items.find((i) => itemKey(i) === key)
}

function bindEvents(): void {
    // Mode switcher (preserves active search query so you can toggle between My Drive & Attachments)
    el('#btn-mode-drive').addEventListener('click', () => {
        if (state.mode === 'drive') return
        state.mode = 'drive'
        void loadItems()
    })
    el('#btn-mode-attachments').addEventListener('click', () => {
        if (state.mode === 'attachments') return
        state.mode = 'attachments'
        void loadItems()
    })

    // Up & breadcrumbs
    el('#btn-up').addEventListener('click', () => {
        if (state.path.length <= 1) return
        state.path.pop()
        state.parentId = state.path[state.path.length - 1]!.id
        void loadItems()
    })
    el('#breadcrumbs').addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-crumb-idx]')
        if (!btn) return
        const idx = Number(btn.dataset.crumbIdx)
        state.path = state.path.slice(0, idx + 1)
        state.parentId = state.path[state.path.length - 1]!.id
        void loadItems()
    })

    // Search
    el<HTMLInputElement>('#drive-search').addEventListener('input', (e) => {
        state.searchQuery = (e.target as HTMLInputElement).value.trim()
        if (searchTimer) clearTimeout(searchTimer)
        searchTimer = setTimeout(() => { void loadItems() }, 240)
    })

    // Sorting (desktop headers + mobile select)
    document.querySelectorAll<HTMLButtonElement>('[data-sort-col]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const col = btn.dataset.sortCol as SortField
            if (state.sortField === col) {
                state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc'
            } else {
                state.sortField = col
                state.sortDir = col === 'name' ? 'asc' : 'desc'
            }
            renderSortIndicators()
            renderItems()
        })
    })
    el<HTMLSelectElement>('#mobile-sort').addEventListener('change', (e) => {
        const [field, dir] = (e.target as HTMLSelectElement).value.split(':') as [SortField, SortDir]
        state.sortField = field
        state.sortDir = dir
        renderSortIndicators()
        renderItems()
    })

    // Upload (button, drag & drop, paste)
    const uploadInput = el<HTMLInputElement>('#file-upload-input')
    el('#btn-upload').addEventListener('click', () => uploadInput.click())
    uploadInput.addEventListener('change', () => {
        if (uploadInput.files?.length) {
            void uploadFiles(uploadInput.files)
            uploadInput.value = ''
        }
    })
    const dropZone = el<HTMLElement>('#drop-zone')
    dropZone.addEventListener('dragover', (e) => { e.preventDefault() })
    dropZone.addEventListener('drop', (e) => {
        e.preventDefault()
        if (e.dataTransfer?.files?.length) void uploadFiles(e.dataTransfer.files)
    })
    window.addEventListener('paste', (e) => {
        const active = document.activeElement
        if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) return
        const files = Array.from(e.clipboardData?.items || [])
            .filter((i) => i.kind === 'file')
            .map((i) => i.getAsFile())
            .filter((f): f is File => f !== null)
        if (files.length) void uploadFiles(files)
    })

    // File list interactions
    el('#items-list').addEventListener('click', (e) => {
        const target = e.target as HTMLElement

        const menuBtn = target.closest<HTMLButtonElement>('[data-open-menu]')
        if (menuBtn) {
            e.stopPropagation()
            const item = findItemByKey(menuBtn.dataset.openMenu!)
            if (item) openActionSheet(item)
            return
        }

        const quickViewBtn = target.closest<HTMLButtonElement>('[data-quick-view]')
        if (quickViewBtn) {
            e.stopPropagation()
            const item = findItemByKey(quickViewBtn.dataset.quickView!)
            if (item) void viewItem(item)
            return
        }

        const row = target.closest<HTMLElement>('[data-item-row]')
        if (row) {
            const item = findItemByKey(row.dataset.itemRow!)
            if (!item) return
            if (item.kind === 'folder') {
                void viewItem(item)
            } else if (window.innerWidth < 1024) {
                openActionSheet(item)
            } else {
                void openInspector(item)
            }
        }
    })

    // Action sheet
    el('#btn-close-sheet').addEventListener('click', closeActionSheet)
    el('#action-sheet-scrim').addEventListener('click', (e) => {
        if (e.target === e.currentTarget) closeActionSheet()
    })
    el('#action-sheet-list').addEventListener('click', async (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-sheet-action]')
        if (!btn) return
        const action = btn.dataset.sheetAction!
        const item = findItemByKey(btn.dataset.sheetKey!)
        closeActionSheet()
        if (!item) return

        if (action === 'view') await viewItem(item)
        else if (action === 'info') await openInspector(item)
        else if (action === 'download') await downloadItem(item)
        else if (action === 'rename' && item.drive_item_id) {
            state.renameTargetId = item.drive_item_id
            el<HTMLInputElement>('#input-rename').value = item.display_name
            el('#rename-error').classList.add('hidden')
            el('#modal-rename').classList.remove('hidden')
            el<HTMLInputElement>('#input-rename').focus()
        } else if (action === 'move' && item.drive_item_id) {
            state.moveTargetItem = item
            el('#move-item-label').textContent = item.display_name
            el<HTMLInputElement>('#move-search').value = ''
            el('#modal-move').classList.remove('hidden')
            void loadMoveDestinations('')
        } else if (action === 'delete') {
            await deleteItem(item)
        }
    })

    // Inspector interactions
    el('#btn-close-inspector').addEventListener('click', () => {
        state.selectedItem = null
        state.inspectorInfo = null
        renderItems()
        renderInspector()
    })

    el('#inspector-body').addEventListener('click', async (e) => {
        const target = e.target as HTMLElement
        if (target.closest('#insp-btn-view') && state.selectedItem) {
            await viewItem(state.selectedItem)
            return
        }
        if (target.closest('#insp-btn-download') && state.selectedItem) {
            await downloadItem(state.selectedItem)
            return
        }
        if (target.closest('#insp-btn-save') && state.inspectorInfo) {
            const filename = el<HTMLInputElement>('#insp-filename').value.trim()
            const summary = el<HTMLTextAreaElement>('#insp-summary').value.trim()
            await patchInspector({ filename: filename || undefined, summary })
            return
        }
        if (target.closest('#insp-btn-add-tag') && state.inspectorInfo) {
            const inp = el<HTMLInputElement>('#insp-tag-input')
            const tag = inp.value.trim().toLowerCase().replace(/^#/, '')
            if (!tag) return
            const next = Array.from(new Set([...(state.inspectorInfo.tag_list || []), tag]))
            inp.value = ''
            await patchInspector({ tag_list: next })
            return
        }
        const remTag = target.closest<HTMLButtonElement>('[data-remove-tag]')
        if (remTag && state.inspectorInfo) {
            const next = (state.inspectorInfo.tag_list || []).filter((t) => t !== remTag.dataset.removeTag)
            await patchInspector({ tag_list: next })
        }
    })

    // New folder modal
    const modalFolder = el<HTMLElement>('#modal-folder')
    el('#btn-new-folder').addEventListener('click', () => {
        el<HTMLInputElement>('#input-folder-name').value = ''
        el('#folder-error').classList.add('hidden')
        modalFolder.classList.remove('hidden')
        el<HTMLInputElement>('#input-folder-name').focus()
    })
    el('#btn-cancel-folder').addEventListener('click', () => modalFolder.classList.add('hidden'))
    el('#form-folder').addEventListener('submit', async (e) => {
        e.preventDefault()
        const name = el<HTMLInputElement>('#input-folder-name').value.trim()
        if (!name) return
        const res = await api('POST', '/api/drive/folders', { parent_id: state.parentId, display_name: name })
        if (!res.ok) {
            el('#folder-error').textContent = await apiError(res)
            el('#folder-error').classList.remove('hidden')
            return
        }
        modalFolder.classList.add('hidden')
        await loadItems()
    })

    // Rename modal
    const modalRename = el<HTMLElement>('#modal-rename')
    el('#btn-cancel-rename').addEventListener('click', () => modalRename.classList.add('hidden'))
    el('#form-rename').addEventListener('submit', async (e) => {
        e.preventDefault()
        if (!state.renameTargetId) return
        const name = el<HTMLInputElement>('#input-rename').value.trim()
        if (!name) return
        const res = await api('PATCH', `/api/drive/items/${state.renameTargetId}`, { display_name: name })
        if (!res.ok) {
            el('#rename-error').textContent = await apiError(res)
            el('#rename-error').classList.remove('hidden')
            return
        }
        modalRename.classList.add('hidden')
        await loadItems()
    })

    // Move modal
    const modalMove = el<HTMLElement>('#modal-move')
    el('#btn-close-move').addEventListener('click', () => modalMove.classList.add('hidden'))
    el<HTMLInputElement>('#move-search').addEventListener('input', (e) => {
        const q = (e.target as HTMLInputElement).value
        if (moveSearchTimer) clearTimeout(moveSearchTimer)
        moveSearchTimer = setTimeout(() => { void loadMoveDestinations(q) }, 220)
    })
    el('#move-dest-list').addEventListener('click', async (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-move-dest]')
        if (!btn || !state.moveTargetItem?.drive_item_id) return
        const raw = btn.dataset.moveDest!
        const parent_id = raw === 'root' ? null : Number(raw)
        const res = await api('PATCH', `/api/drive/items/${state.moveTargetItem.drive_item_id}`, { parent_id })
        if (!res.ok) { alert(await apiError(res)); return }
        modalMove.classList.add('hidden')
        await loadItems()
    })

    // Viewer & Audio player close
    el('#btn-close-viewer').addEventListener('click', closeViewer)
    el('#modal-viewer').addEventListener('click', (e) => {
        if (e.target === e.currentTarget) closeViewer()
    })
    el('#viewer-prev').addEventListener('click', () => { void stepViewer(-1) })
    el('#viewer-next').addEventListener('click', () => { void stepViewer(1) })
    document.addEventListener('keydown', (e) => {
        if (!state.viewerItem) return
        if (e.key === 'Escape') {
            closeViewer()
        } else if (e.key === 'ArrowLeft') {
            e.preventDefault()
            void stepViewer(-1)
        } else if (e.key === 'ArrowRight') {
            e.preventDefault()
            void stepViewer(1)
        }
    })
    el('#btn-close-audio').addEventListener('click', () => {
        const p = el<HTMLAudioElement>('#audio-player')
        p.pause()
        p.src = ''
        el('#audio-bar').classList.add('hidden')
    })
}

// ── Boot ──────────────────────────────────────────────────────────────────────

async function boot(): Promise<void> {
    initSuiteMenu('drive')
    const user = await requireUser()
    if (!user) return

    state.user = user
    applyUserToHeader(user)
    bindEvents()

    await loadItems()
    el('#loading').classList.add('hidden')
    el('#workspace').classList.remove('hidden')
}

void boot()
