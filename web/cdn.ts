import { api } from './lib/api.ts'
import { escHtml, qs } from './lib/dom.ts'
import { applyUserToHeader, initSuiteMenu, requireUser } from './lib/session.ts'

type CdnFolder = { name: string; prefix: string }
type CdnObject = {
    key: string
    name: string
    url: string
    content_type: string
    size: number
    uploaded?: string | null
}

const TEXT_PREVIEW_TYPES = ['application/json', 'text/plain', 'text/csv', 'text/markdown', 'application/xml', 'text/xml']
const MAX_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024

const EXTENSION_MIME_TYPES: Record<string, string> = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
    svg: 'image/svg+xml', ico: 'image/x-icon', avif: 'image/avif', bmp: 'image/bmp',
    json: 'application/json', js: 'application/javascript', mjs: 'application/javascript',
    css: 'text/css', html: 'text/html', xml: 'application/xml', txt: 'text/plain', csv: 'text/csv', md: 'text/markdown',
    woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
    pdf: 'application/pdf', zip: 'application/zip',
    mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
    mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg',
}

let currentPrefix = ''
let currentCursor: string | null = null
let allObjects: CdnObject[] = []
let allFolders: CdnFolder[] = []
const selectedKeys = new Set<string>()
let rowMenuKey: string | null = null

const fmt = (n: number) => Number(n).toLocaleString()

function formatBytes(bytes: number): string {
    if (!bytes || bytes < 1) return '0 B'
    const units = ['B', 'KB', 'MB', 'GB', 'TB']
    const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
    return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`
}

function toast(message: string): void {
    const node = document.createElement('div')
    node.className = 'fixed bottom-6 left-1/2 -translate-x-1/2 bg-g-black text-white text-sm px-4 py-2 rounded-full shadow-lg z-[70]'
    node.textContent = message
    document.body.appendChild(node)
    setTimeout(() => node.remove(), 2000)
}

function copyText(text: string, message: string): void {
    navigator.clipboard.writeText(text).then(() => toast(message)).catch(() => toast('Copy failed'))
}

function detectFileContentType(file: File): string {
    if (file.type) return file.type
    const ext = file.name.split('.').pop()?.toLowerCase() ?? ''
    return EXTENSION_MIME_TYPES[ext] ?? ''
}

function effectivePreviewType(obj: CdnObject): string {
    const ct = obj.content_type || ''
    if (ct && ct !== 'application/octet-stream') return ct
    const ext = obj.name.split('.').pop()?.toLowerCase() ?? ''
    return EXTENSION_MIME_TYPES[ext] ?? ct
}

async function loadStats(): Promise<void> {
    try {
        const res = await api('GET', '/api/admin/cdn/stats')
        if (!res.ok) return
        const data = (await res.json()) as { count: number; total_size: number }
        qs('#stat-count').textContent = fmt(data.count)
        qs('#stat-size').textContent = formatBytes(data.total_size)
    } catch {
        // non-fatal
    }
}

async function loadObjects(prefix: string, cursor: string | null, append: boolean): Promise<void> {
    const params = new URLSearchParams({ prefix })
    if (cursor) params.set('cursor', cursor)
    const res = await api('GET', `/api/admin/cdn/objects?${params}`)
    if (!res.ok) throw new Error(`Failed to list objects (HTTP ${res.status})`)
    const data = (await res.json()) as { folders: CdnFolder[]; objects: CdnObject[]; cursor: string | null }
    allFolders = append ? allFolders : data.folders
    allObjects = append ? allObjects.concat(data.objects) : data.objects
    currentCursor = data.cursor
    renderBreadcrumb(prefix)
    renderTable()
    qs('#btn-load-more').classList.toggle('hidden', !currentCursor)
}

function navigateTo(prefix: string): void {
    currentPrefix = prefix
    currentCursor = null
    selectedKeys.clear()
    updateBulkBar()
    qs<HTMLInputElement>('#upload-prefix').value = prefix
    loadObjects(prefix, null, false).catch((e) => toast(String(e instanceof Error ? e.message : e)))
}

function renderBreadcrumb(prefix: string): void {
    const parts = prefix.split('/').filter(Boolean)
    let acc = ''
    const crumbs = [{ label: 'root', prefix: '' }]
    for (const part of parts) {
        acc += `${part}/`
        crumbs.push({ label: part, prefix: acc })
    }
    const host = qs('#breadcrumb')
    host.innerHTML = crumbs.map((c, i) => `
        <button type="button" data-prefix="${escHtml(c.prefix)}" class="hover:text-g-blue hover:underline ${i === crumbs.length - 1 ? 'text-g-black font-medium' : ''}">${escHtml(c.label)}</button>
        ${i < crumbs.length - 1 ? '<span class="text-g-border">/</span>' : ''}`).join('')
}

function updateBulkBar(): void {
    const count = selectedKeys.size
    qs('#btn-bulk-delete').classList.toggle('hidden', count === 0)
    qs('#bulk-delete-count').textContent = String(count)
    qs<HTMLInputElement>('#select-all').checked = count > 0 && count === allObjects.length
}

function closeRowMenu(): void {
    rowMenuKey = null
    qs('#row-menu').classList.add('hidden')
}

function toggleRowMenu(btn: HTMLElement, key: string): void {
    const menu = qs('#row-menu')
    if (rowMenuKey === key && !menu.classList.contains('hidden')) {
        closeRowMenu()
        return
    }
    rowMenuKey = key
    menu.innerHTML = `
        <button type="button" data-menu-action="copy-markdown" data-key="${escHtml(key)}" class="block w-full text-left px-3 py-2 text-xs rounded-lg hover:bg-[#F7F8FA]">Copy Markdown</button>
        <button type="button" data-menu-action="purge" data-key="${escHtml(key)}" class="block w-full text-left px-3 py-2 text-xs rounded-lg hover:bg-[#F7F8FA]">Purge from cache</button>
        <button type="button" data-menu-action="delete" data-key="${escHtml(key)}" class="block w-full text-left px-3 py-2 text-xs rounded-lg hover:bg-red-50 text-red-600">Delete</button>`
    const rect = btn.getBoundingClientRect()
    const menuWidth = menu.offsetWidth || 176
    menu.style.left = `${Math.max(8, rect.right - menuWidth)}px`
    menu.style.top = `${Math.min(rect.bottom + 4, window.innerHeight - 120)}px`
    menu.classList.remove('hidden')
}

function renderTable(): void {
    const filter = qs<HTMLInputElement>('#filter-input').value.trim().toLowerCase()
    const folders = allFolders.filter((f) => !filter || f.name.toLowerCase().includes(filter))
    const objects = allObjects.filter((o) => !filter || o.name.toLowerCase().includes(filter))

    const folderRows = folders.map((f) => `
        <tr class="border-b border-g-border hover:bg-[#F7F8FA]">
            <td class="px-4 py-3"></td>
            <td class="px-4 py-3">
                <button type="button" data-nav-prefix="${escHtml(f.prefix)}" class="flex items-center gap-2 font-medium text-g-black hover:text-g-blue">
                    <svg class="w-4 h-4 text-g-gray" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-8l-2-2H5a2 2 0 00-2 2z" /></svg>
                    ${escHtml(f.name)}/
                </button>
            </td>
            <td class="px-4 py-3 text-g-gray">Folder</td>
            <td class="px-4 py-3 text-g-gray">—</td>
            <td class="px-4 py-3 text-g-gray">—</td>
            <td class="px-4 py-3"></td>
        </tr>`).join('')

    const objectRows = objects.map((o) => {
        const modified = o.uploaded ? new Date(o.uploaded).toLocaleString() : '—'
        const sel = selectedKeys.has(o.key)
        return `
            <tr class="cdn-row border-b border-g-border hover:bg-[#F7F8FA]" data-selected="${sel ? 'true' : 'false'}">
                <td class="px-4 py-3"><input type="checkbox" data-key="${escHtml(o.key)}" ${sel ? 'checked' : ''}></td>
                <td class="px-4 py-3">
                    <button type="button" data-action="preview" data-key="${escHtml(o.key)}" class="text-g-black hover:text-g-blue font-medium text-left break-all">${escHtml(o.name)}</button>
                </td>
                <td class="px-4 py-3 text-g-gray">${escHtml(o.content_type)}</td>
                <td class="px-4 py-3 text-g-gray">${formatBytes(o.size)}</td>
                <td class="px-4 py-3 text-g-gray">${escHtml(modified)}</td>
                <td class="px-4 py-3 text-right whitespace-nowrap">
                    <button type="button" data-action="copy-url" data-key="${escHtml(o.key)}" class="text-xs text-g-blue hover:underline mr-3">Copy URL</button>
                    <button type="button" data-menu-toggle="${escHtml(o.key)}" class="p-1 text-g-gray hover:text-g-black">⋮</button>
                </td>
            </tr>`
    }).join('')

    qs('#object-rows').innerHTML = folderRows + objectRows
    qs('#empty-state').classList.toggle('hidden', folders.length + objects.length > 0)
}

async function openPreview(obj: CdnObject): Promise<void> {
    qs('#preview-title').textContent = obj.name
    const body = qs('#preview-body')
    body.innerHTML = '<div class="flex justify-center py-10"><div class="spinner"></div></div>'
    qs('#preview-modal').classList.remove('hidden')

    const ct = effectivePreviewType(obj)
    if (ct.startsWith('image/')) {
        body.innerHTML = `<img src="${escHtml(obj.url)}" class="max-w-full max-h-[65vh] mx-auto rounded-lg">`
    } else if (ct.startsWith('video/')) {
        body.innerHTML = `<video src="${escHtml(obj.url)}" controls class="max-w-full max-h-[65vh] mx-auto rounded-lg"></video>`
    } else if (ct.startsWith('audio/')) {
        body.innerHTML = `<audio src="${escHtml(obj.url)}" controls class="w-full"></audio>`
    } else if (TEXT_PREVIEW_TYPES.includes(ct) && obj.size <= MAX_TEXT_PREVIEW_BYTES) {
        try {
            const text = await fetch(obj.url).then((r) => r.text())
            body.innerHTML = `<pre class="text-xs bg-[#F7F8FA] rounded-lg p-4 overflow-auto whitespace-pre-wrap break-all">${escHtml(text)}</pre>`
        } catch {
            body.innerHTML = '<p class="text-sm text-g-gray">Could not load preview.</p>'
        }
    } else {
        body.innerHTML = `<p class="text-sm text-g-gray">No inline preview available for this type.</p><a href="${escHtml(obj.url)}" target="_blank" class="text-g-blue text-sm hover:underline">Open / download →</a>`
    }
}

async function deleteKeys(keys: string[]): Promise<void> {
    if (!keys.length) return
    if (!confirm(`Delete ${keys.length} object${keys.length > 1 ? 's' : ''}? This cannot be undone.`)) return
    try {
        const res = await api('DELETE', '/api/admin/cdn/objects', { keys })
        if (!res.ok) throw new Error('Delete failed')
        keys.forEach((k) => selectedKeys.delete(k))
        toast('Deleted')
        navigateTo(currentPrefix)
        void loadStats()
    } catch (e) {
        toast(e instanceof Error ? e.message : String(e))
    }
}

async function purgeKeys(keys: string[]): Promise<void> {
    try {
        const res = await api('POST', '/api/admin/cdn/purge', { keys })
        const data = (await res.json().catch(() => ({}))) as { error?: string }
        if (!res.ok) throw new Error(data.error || 'Purge failed')
        toast('Cache purge requested')
    } catch (e) {
        toast(e instanceof Error ? e.message : String(e))
    }
}

async function handleRowAction(action: string, key: string): Promise<void> {
    const obj = allObjects.find((o) => o.key === key)
    if (!obj) return
    if (action === 'preview') return openPreview(obj)
    if (action === 'copy-url') return copyText(obj.url, 'URL copied')
    if (action === 'copy-markdown') return copyText(`![${obj.name}](${obj.url})`, 'Markdown copied')
    if (action === 'purge') return purgeKeys([key])
    if (action === 'delete') return deleteKeys([key])
}

function uploadFiles(files: File[], overwriteKeys?: Set<string>): void {
    const prefix = qs<HTMLInputElement>('#upload-prefix').value
    const cachePreset = qs<HTMLSelectElement>('#upload-cache-preset').value
    for (const file of files) {
        uploadOne(file, prefix, cachePreset, Boolean(overwriteKeys?.has(file.name)))
    }
}

function uploadOne(file: File, prefix: string, cachePreset: string, overwrite: boolean): void {
    const list = qs('#upload-progress-list')
    const row = document.createElement('div')
    row.className = 'text-sm'
    row.innerHTML = `
        <div class="flex items-center justify-between text-xs text-g-gray mb-1">
            <span class="truncate">${escHtml(file.name)}</span>
            <span data-pct>0%</span>
        </div>
        <div class="h-1.5 bg-[#E3E3E3] rounded-full overflow-hidden">
            <div data-bar class="h-full bg-g-blue transition-all" style="width:0%"></div>
        </div>`
    list.appendChild(row)

    const form = new FormData()
    form.append('file', file)
    form.append('prefix', prefix)
    form.append('cachePreset', cachePreset)
    form.append('contentType', detectFileContentType(file))
    if (overwrite) form.append('overwrite', 'true')

    const xhr = new XMLHttpRequest()
    xhr.open('POST', '/api/admin/cdn/objects')
    xhr.upload.addEventListener('progress', (e) => {
        if (!e.lengthComputable) return
        const pct = Math.round((e.loaded / e.total) * 100)
        const bar = row.querySelector<HTMLElement>('[data-bar]')
        const pctEl = row.querySelector<HTMLElement>('[data-pct]')
        if (bar) bar.style.width = `${pct}%`
        if (pctEl) pctEl.textContent = `${pct}%`
    })
    xhr.addEventListener('load', () => {
        const pctEl = row.querySelector<HTMLElement>('[data-pct]')
        const bar = row.querySelector<HTMLElement>('[data-bar]')
        if (xhr.status === 201) {
            if (pctEl) pctEl.textContent = 'Done'
            setTimeout(() => row.remove(), 1500)
            navigateTo(currentPrefix)
            void loadStats()
            return
        }
        if (xhr.status === 409) {
            row.remove()
            if (confirm(`"${file.name}" already exists. Overwrite it?`)) {
                uploadFiles([file], new Set([file.name]))
            }
            return
        }
        if (pctEl) pctEl.textContent = 'Failed'
        bar?.classList.replace('bg-g-blue', 'bg-red-500')
    })
    xhr.addEventListener('error', () => {
        const pctEl = row.querySelector<HTMLElement>('[data-pct]')
        const bar = row.querySelector<HTMLElement>('[data-bar]')
        if (pctEl) pctEl.textContent = 'Failed'
        bar?.classList.replace('bg-g-blue', 'bg-red-500')
    })
    xhr.send(form)
}

function bindEvents(): void {
    qs('#breadcrumb').addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-prefix]')
        if (btn) navigateTo(btn.dataset.prefix || '')
    })

    qs('#object-rows').addEventListener('click', (e) => {
        const t = e.target as HTMLElement
        const navBtn = t.closest<HTMLButtonElement>('button[data-nav-prefix]')
        if (navBtn) { navigateTo(navBtn.dataset.navPrefix || ''); return }
        const actBtn = t.closest<HTMLElement>('[data-action]')
        if (actBtn) { void handleRowAction(actBtn.dataset.action!, actBtn.dataset.key!); return }
        const menuBtn = t.closest<HTMLElement>('[data-menu-toggle]')
        if (menuBtn) { e.stopPropagation(); toggleRowMenu(menuBtn, menuBtn.dataset.menuToggle!) }
    })

    qs('#object-rows').addEventListener('change', (e) => {
        const cb = (e.target as HTMLElement).closest<HTMLInputElement>('input[data-key]')
        if (!cb) return
        const key = cb.dataset.key!
        if (cb.checked) selectedKeys.add(key); else selectedKeys.delete(key)
        cb.closest('tr')?.setAttribute('data-selected', cb.checked ? 'true' : 'false')
        updateBulkBar()
    })

    qs('#row-menu').addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-menu-action]')
        if (!btn) return
        e.stopPropagation()
        void handleRowAction(btn.dataset.menuAction!, btn.dataset.key!)
        closeRowMenu()
    })

    document.addEventListener('click', closeRowMenu)
    window.addEventListener('scroll', closeRowMenu, true)
    window.addEventListener('resize', closeRowMenu)

    qs<HTMLInputElement>('#select-all').addEventListener('change', (e) => {
        selectedKeys.clear()
        if ((e.target as HTMLInputElement).checked) allObjects.forEach((o) => selectedKeys.add(o.key))
        renderTable()
        updateBulkBar()
    })

    qs('#btn-bulk-delete').addEventListener('click', () => { void deleteKeys([...selectedKeys]) })
    qs('#filter-input').addEventListener('input', renderTable)
    qs('#btn-load-more').addEventListener('click', () => {
        loadObjects(currentPrefix, currentCursor, true).catch((e) => toast(String(e instanceof Error ? e.message : e)))
    })

    qs('#btn-preview-close').addEventListener('click', () => qs('#preview-modal').classList.add('hidden'))
    qs('#preview-modal').addEventListener('click', (e) => {
        if (e.target === e.currentTarget) qs('#preview-modal').classList.add('hidden')
    })

    const dropzone = qs('#dropzone')
    const fileInput = qs<HTMLInputElement>('#file-input')
    qs('#btn-browse').addEventListener('click', () => fileInput.click())
    dropzone.addEventListener('click', (e) => { if (e.target === dropzone) fileInput.click() })
    fileInput.addEventListener('change', () => {
        if (fileInput.files?.length) uploadFiles([...fileInput.files])
        fileInput.value = ''
    })
    for (const evt of ['dragenter', 'dragover']) {
        dropzone.addEventListener(evt, (e) => { e.preventDefault(); dropzone.classList.add('drag-over') })
    }
    for (const evt of ['dragleave', 'drop']) {
        dropzone.addEventListener(evt, (e) => { e.preventDefault(); dropzone.classList.remove('drag-over') })
    }
    dropzone.addEventListener('drop', (e) => {
        const files = [...((e as DragEvent).dataTransfer?.files || [])]
        if (files.length) uploadFiles(files)
    })
}

async function boot(): Promise<void> {
    initSuiteMenu('admin')
    const user = await requireUser()
    if (!user) return

    applyUserToHeader(user)
    bindEvents()

    try {
        await loadObjects('', null, false)
        void loadStats()
    } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        qs('#loading').classList.add('hidden')
        if (msg.includes('403')) {
            qs('#no-access-state').classList.remove('hidden')
        } else {
            qs('#error-msg').textContent = msg
            qs('#error-state').classList.remove('hidden')
        }
        return
    }

    qs('#loading').classList.add('hidden')
    qs('#content').classList.remove('hidden')
}

void boot()
