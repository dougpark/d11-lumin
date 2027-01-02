import { marked } from 'marked'
import { api, apiError } from './lib/api.ts'
import { escHtml, qs } from './lib/dom.ts'
import { openLightbox, type LightboxItem } from './lib/lightbox.ts'
import { applyUserToHeader, initSuiteMenu, requireUser, type CurrentUser } from './lib/session.ts'

// ── Types ─────────────────────────────────────────────────────────────────────

type NoteChannel = {
    id: number
    name: string
    active_count: number
    archived_count: number
}

type NoteItem = {
    note_id: number
    channel_id: number
    pinned: number
    content: string
    tag_list: string
    created_at: string
    last_modified_at: string
    is_archived: number
    attachment_count: number
    title: string
    excerpt: string
    slug: string | null
    is_blog: number
    is_published: number
    published_at: string | null
}

type NoteAttachment = {
    attachment_id: number
    attachment_slug: string
    filename: string
    content_type: string
    size: number
    permalink_url: string
    markdown: string
}

type DrivePickerItem = {
    drive_item_id: number
    filename: string
    content_type: string
    size: number
    created_at: string
}

type FolderSelection = 'all' | 'archived' | number
type ListFilter = 'all' | 'pinned' | 'blog'

type D11NotesEditorApi = {
    init(opts: {
        state: Record<string, unknown>
        input: HTMLTextAreaElement
        titleInput?: HTMLInputElement | null
        onEditorPaste?: (event: ClipboardEvent) => void
        onEditorInput?: () => void
        onEditorBlur?: () => void
        enableCustomShortcuts?: boolean
    }): void
    getValue(fallback: HTMLTextAreaElement): string
    setValue(value: string, fallback: HTMLTextAreaElement): void
    setEditorVisible(visible: boolean, fallback: HTMLTextAreaElement): void
    refresh(): void
    focus(fallback: HTMLTextAreaElement): void
    getCursor(fallback: HTMLTextAreaElement): unknown
    insertAtCursor(text: string, fallback: HTMLTextAreaElement, cursor?: unknown): unknown
}

declare global {
    interface Window {
        D11NotesEditorShortcuts?: D11NotesEditorApi
    }
}

// ── State ─────────────────────────────────────────────────────────────────────

const state = {
    user: null as CurrentUser | null,
    channels: [] as NoteChannel[],
    allActiveCount: 0,
    archivedCount: 0,
    selectedFolder: 'all' as FolderSelection,
    listFilter: 'all' as ListFilter,
    searchQuery: '',
    notes: [] as NoteItem[],
    activeNoteId: null as number | null,
    attachments: [] as NoteAttachment[],
    previewMode: false,
    attachmentsOpen: false,
    blogOpen: false,
    foldersCollapsed: localStorage.getItem('lumin_notes_folders_collapsed') === '1',
    focusMode: localStorage.getItem('lumin_notes_focus_mode') === '1',
    mobileEditorOpen: false,
    dirtyContent: false,
    dirtyTitle: false,
    saving: false,
    // Kept for D11NotesEditorShortcuts compatibility
    notePreviewOpen: false,
    activeScreen: 'editor',
}

let contentSaveTimer: ReturnType<typeof setTimeout> | null = null
let titleSaveTimer: ReturnType<typeof setTimeout> | null = null
let searchTimer: ReturnType<typeof setTimeout> | null = null
let driveSearchTimer: ReturnType<typeof setTimeout> | null = null
let editorReady = false

// ── Helpers ───────────────────────────────────────────────────────────────────

const el = <T extends HTMLElement>(sel: string) => qs(sel) as T

function activeNote(): NoteItem | null {
    if (state.activeNoteId === null) return null
    return state.notes.find((n) => n.note_id === state.activeNoteId) ?? null
}

function getEditorContent(): string {
    const input = el<HTMLTextAreaElement>('#note-editor-input')
    return window.D11NotesEditorShortcuts?.getValue
        ? window.D11NotesEditorShortcuts.getValue(input)
        : input.value
}

function setEditorContent(value: string): void {
    const input = el<HTMLTextAreaElement>('#note-editor-input')
    if (window.D11NotesEditorShortcuts?.setValue) {
        window.D11NotesEditorShortcuts.setValue(value, input)
    } else {
        input.value = value
    }
}

function parseTagList(raw: string): string[] {
    try {
        const parsed = JSON.parse(raw || '[]')
        return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === 'string') : []
    } catch {
        return []
    }
}

function deriveNoteTitle(note: NoteItem): string {
    if (note.title?.trim()) return note.title.trim()
    const firstLine = (note.content || '')
        .split('\n')
        .map((l) => l.replace(/^#+\s*/, '').trim())
        .find((l) => l.length > 0)
    return firstLine ? firstLine.slice(0, 80) : 'Untitled note'
}

function deriveNoteSnippet(note: NoteItem): string {
    const lines = (note.content || '')
        .split('\n')
        .map((l) => l.replace(/^#+\s*/, '').replace(/!\[.*?\]\(.*?\)/g, '[image]').replace(/[*_`>-]/g, '').trim())
        .filter((l) => l.length > 0)
    const title = deriveNoteTitle(note)
    const snippetLine = lines.find((l) => l !== title) || lines[0] || ''
    return snippetLine.slice(0, 110)
}

function formatRelDate(iso: string): string {
    if (!iso) return ''
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ''
    const diffMs = Date.now() - d.getTime()
    const mins = Math.floor(diffMs / 60_000)
    if (mins < 1) return 'Just now'
    if (mins < 60) return `${mins}m ago`
    const hrs = Math.floor(mins / 60)
    if (hrs < 24) return `${hrs}h ago`
    const days = Math.floor(hrs / 24)
    if (days < 7) return `${days}d ago`
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function setSaveStatus(text: string, tone: 'idle' | 'saving' | 'error' = 'idle'): void {
    const node = el<HTMLSpanElement>('#save-indicator')
    node.textContent = text
    node.className = 'save-indicator text-xs mr-1 ' + (
        tone === 'error' ? 'text-red-500 font-medium'
            : tone === 'saving' ? 'text-g-blue'
                : 'text-g-gray'
    )
}

function updateWordCount(): void {
    const words = getEditorContent().trim().split(/\s+/).filter(Boolean).length
    el<HTMLSpanElement>('#word-count').textContent = `${words} word${words === 1 ? '' : 's'}`
}

// ── Layout & Collapsible Panes ────────────────────────────────────────────────

function applyPaneLayout(): void {
    const paneFolders = el<HTMLElement>('#pane-folders')
    const paneList = el<HTMLElement>('#pane-list')
    const paneEditor = el<HTMLElement>('#pane-editor')
    const btnFolders = el<HTMLButtonElement>('#btn-toggle-folders')
    const btnFocus = el<HTMLButtonElement>('#btn-toggle-focus')

    const hideFoldersDesktop = state.focusMode || state.foldersCollapsed
    paneFolders.classList.toggle('lg:hidden', hideFoldersDesktop)
    paneList.classList.toggle('lg:hidden', state.focusMode)

    // Mobile (< md) master/detail toggle
    paneList.classList.toggle('hidden', state.mobileEditorOpen)
    paneList.classList.toggle('md:flex', true)
    paneEditor.classList.toggle('hidden', !state.mobileEditorOpen)
    paneEditor.classList.toggle('flex', state.mobileEditorOpen)

    btnFolders.classList.toggle('text-g-blue', !hideFoldersDesktop)
    btnFolders.classList.toggle('bg-blue-50', !hideFoldersDesktop)
    btnFocus.classList.toggle('text-g-blue', state.focusMode)
    btnFocus.classList.toggle('bg-blue-50', state.focusMode)

    window.D11NotesEditorShortcuts?.refresh?.()
}

function openMobileFoldersDrawer(open: boolean): void {
    const paneFolders = el<HTMLElement>('#pane-folders')
    const scrim = el<HTMLElement>('#folders-scrim')
    paneFolders.classList.toggle('-translate-x-full', !open)
    paneFolders.classList.toggle('translate-x-0', open)
    scrim.classList.toggle('hidden', !open)
}

// ── Data Loading ──────────────────────────────────────────────────────────────

async function loadChannels(): Promise<void> {
    const res = await api('GET', '/api/notes/channels')
    if (!res.ok) throw new Error(await apiError(res))
    const json = (await res.json()) as {
        data: NoteChannel[]
        meta?: { all_active_count?: number; archived_count?: number }
    }
    state.channels = json.data || []
    state.allActiveCount = json.meta?.all_active_count ?? 0
    state.archivedCount = json.meta?.archived_count ?? 0
    renderFolders()
    renderFolderMoveOptions()
}

async function loadNotes(selectNoteId?: number | null): Promise<void> {
    const params = new URLSearchParams()
    if (typeof state.selectedFolder === 'number') {
        params.set('channel_id', String(state.selectedFolder))
    }
    if (state.selectedFolder === 'archived') {
        params.set('archived', 'only')
    }
    if (state.searchQuery.trim()) {
        params.set('q', state.searchQuery.trim())
    }
    params.set('limit', '200')

    const res = await api('GET', `/api/notes?${params.toString()}`)
    if (!res.ok) throw new Error(await apiError(res))
    const json = (await res.json()) as { data: NoteItem[] }
    state.notes = json.data || []

    renderNotesList()

    const targetId = selectNoteId !== undefined ? selectNoteId : state.activeNoteId
    if (targetId && selectNoteId !== undefined && !state.notes.some((n) => n.note_id === targetId)) {
        const singleRes = await api('GET', `/api/notes/${targetId}`)
        if (singleRes.ok) {
            const singleJson = (await singleRes.json()) as { data?: NoteItem }
            if (singleJson.data) {
                state.notes.unshift(singleJson.data)
                renderNotesList()
            }
        }
    }
    if (targetId && state.notes.some((n) => n.note_id === targetId)) {
        await openNote(targetId, { pushMobile: false })
    } else if (state.notes.length > 0 && window.innerWidth >= 768) {
        await openNote(state.notes[0]!.note_id, { pushMobile: false })
    } else {
        state.activeNoteId = null
        renderEditor()
    }
}

// ── Rendering: Pane 1 (Folders) ───────────────────────────────────────────────

function renderFolders(): void {
    const nav = el<HTMLElement>('#folders-list')

    const itemCls = (active: boolean) =>
        'w-full flex items-center justify-between gap-2 px-3 py-2 rounded-[10px] text-sm transition-colors text-left ' +
        (active
            ? 'bg-blue-50 text-g-blue font-semibold'
            : 'text-g-black hover:bg-[#F3F4F6] font-medium')

    const countCls = (active: boolean) =>
        'text-xs tabular-nums px-1.5 py-0.5 rounded-full ' +
        (active ? 'bg-blue-100/80 text-g-blue' : 'text-g-gray')

    const rows: string[] = [
        `<button type="button" data-folder="all" class="${itemCls(state.selectedFolder === 'all')}">
            <span class="truncate">All Notes</span>
            <span class="${countCls(state.selectedFolder === 'all')}">${state.allActiveCount}</span>
        </button>`,
        `<button type="button" data-folder="archived" class="${itemCls(state.selectedFolder === 'archived')}">
            <span class="truncate">Archived</span>
            <span class="${countCls(state.selectedFolder === 'archived')}">${state.archivedCount}</span>
        </button>`,
        `<div class="my-2 border-t border-g-border/70"></div>`,
    ]

    for (const ch of state.channels) {
        const active = state.selectedFolder === ch.id
        rows.push(
            `<button type="button" data-folder="${ch.id}" class="${itemCls(active)}">
                <span class="truncate">${escHtml(ch.name)}</span>
                <span class="${countCls(active)}">${ch.active_count}</span>
            </button>`,
        )
    }

    nav.innerHTML = rows.join('')
}

function renderFolderMoveOptions(): void {
    const select = el<HTMLSelectElement>('#editor-folder-select')
    select.innerHTML = state.channels
        .map((c) => `<option value="${c.id}">${escHtml(c.name)}</option>`)
        .join('')
    const note = activeNote()
    if (note) select.value = String(note.channel_id)
}

// ── Rendering: Pane 2 (Notes List) ────────────────────────────────────────────

function filteredNotes(): NoteItem[] {
    if (state.listFilter === 'pinned') return state.notes.filter((n) => n.pinned === 1)
    if (state.listFilter === 'blog') return state.notes.filter((n) => n.is_blog === 1)
    return state.notes
}

function currentFolderLabel(): string {
    if (state.selectedFolder === 'all') return 'All Notes'
    if (state.selectedFolder === 'archived') return 'Archived'
    return state.channels.find((c) => c.id === state.selectedFolder)?.name || 'Notes'
}

function renderNotesList(): void {
    const list = filteredNotes()
    el<HTMLElement>('#list-folder-title').textContent = currentFolderLabel()
    el<HTMLElement>('#list-count').textContent = `${list.length} note${list.length === 1 ? '' : 's'}`

    const container = el<HTMLElement>('#notes-list')
    if (list.length === 0) {
        container.innerHTML = `
            <div class="text-center py-12 px-4 text-g-gray">
                <p class="text-sm font-medium text-g-black">No notes here</p>
                <p class="text-xs mt-1">${state.searchQuery ? 'Try a different search term.' : 'Create a new note to get started.'}</p>
            </div>`
        return
    }

    container.innerHTML = list.map((note) => {
        const isActive = note.note_id === state.activeNoteId
        const title = deriveNoteTitle(note)
        const snippet = deriveNoteSnippet(note)
        const badges: string[] = []
        if (note.pinned === 1) {
            badges.push('<span class="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200/70">Pinned</span>')
        }
        if (note.is_blog === 1 && note.is_published === 1) {
            badges.push('<span class="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-green-50 text-green-700 border border-green-200/70">Published</span>')
        } else if (note.is_blog === 1) {
            badges.push('<span class="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-purple-50 text-purple-700 border border-purple-200/70">Draft</span>')
        }
        if (note.attachment_count > 0) {
            badges.push(`<span class="text-[10px] text-g-gray">📎 ${note.attachment_count}</span>`)
        }

        return `
            <button type="button" data-note-id="${note.note_id}"
                class="w-full text-left p-3 rounded-[12px] border transition-colors ${
                    isActive
                        ? 'bg-white border-g-blue ring-1 ring-g-blue/20 shadow-xs'
                        : 'bg-white border-g-border/80 hover:border-g-blue/60'
                }">
                <div class="flex items-start justify-between gap-2">
                    <h3 class="text-sm font-semibold text-g-black leading-snug line-clamp-1">${escHtml(title)}</h3>
                    <span class="text-[11px] text-g-gray flex-shrink-0">${escHtml(formatRelDate(note.last_modified_at || note.created_at))}</span>
                </div>
                ${snippet ? `<p class="text-xs text-g-gray mt-1 line-clamp-2 leading-relaxed">${escHtml(snippet)}</p>` : ''}
                ${badges.length ? `<div class="flex items-center flex-wrap gap-1.5 mt-2">${badges.join('')}</div>` : ''}
            </button>`
    }).join('')
}

// ── Rendering: Pane 3 (Editor) ────────────────────────────────────────────────

function renderEditor(): void {
    const note = activeNote()
    const emptyEl = el<HTMLElement>('#editor-empty')
    const activeEl = el<HTMLElement>('#editor-active')

    if (!note) {
        emptyEl.classList.remove('hidden')
        activeEl.classList.add('hidden')
        return
    }

    emptyEl.classList.add('hidden')
    activeEl.classList.remove('hidden')

    el<HTMLInputElement>('#note-title-input').value = note.title || ''
    el<HTMLSelectElement>('#editor-folder-select').value = String(note.channel_id)
    setEditorContent(note.content || '')
    updateWordCount()
    setSaveStatus('Saved')

    // Pin button
    const pinBtn = el<HTMLButtonElement>('#btn-pin-note')
    pinBtn.textContent = note.pinned === 1 ? 'Pinned' : 'Pin'
    pinBtn.classList.toggle('border-amber-400', note.pinned === 1)
    pinBtn.classList.toggle('text-amber-700', note.pinned === 1)
    pinBtn.classList.toggle('bg-amber-50', note.pinned === 1)

    // Archive / Delete buttons
    const archiveBtn = el<HTMLButtonElement>('#btn-archive-note')
    archiveBtn.textContent = note.is_archived === 1 ? 'Restore' : 'Archive'
    el<HTMLButtonElement>('#btn-delete-note').classList.toggle('hidden', note.is_archived !== 1)

    // Attachments badge
    el<HTMLElement>('#attachments-badge').textContent = String(note.attachment_count ?? state.attachments.length)

    // Blog panel
    renderBlogPanel(note)
    applyPreviewMode()
}

function renderBlogPanel(note: NoteItem): void {
    const isAdmin = state.user?.is_admin === 1
    el<HTMLButtonElement>('#btn-toggle-blog').classList.toggle('hidden', !isAdmin)
    if (!isAdmin) {
        el<HTMLElement>('#panel-blog').classList.add('hidden')
        return
    }

    const isBlog = note.is_blog === 1
    const isPub = isBlog && note.is_published === 1
    const pill = el<HTMLElement>('#blog-status-pill')
    pill.textContent = isPub ? 'Published' : isBlog ? 'Blog draft' : 'Not a blog post'
    pill.className = 'text-[11px] font-medium px-2 py-0.5 rounded-full ' + (
        isPub ? 'bg-green-100 text-green-800'
            : isBlog ? 'bg-purple-100 text-purple-800'
                : 'bg-gray-100 text-g-gray'
    )

    const viewLink = el<HTMLAnchorElement>('#blog-view-link')
    if (isPub && note.slug) {
        viewLink.href = `/blog/${encodeURIComponent(note.slug)}`
        viewLink.classList.remove('hidden')
    } else {
        viewLink.classList.add('hidden')
    }

    el<HTMLButtonElement>('#btn-blog-toggle-draft').textContent = isBlog ? 'Remove from blog' : 'Mark as blog draft'
    el<HTMLButtonElement>('#btn-blog-toggle-publish').textContent = isPub ? 'Unpublish' : 'Publish'

    el<HTMLInputElement>('#blog-slug').value = note.slug || ''
    el<HTMLInputElement>('#blog-excerpt').value = note.excerpt || ''
    el<HTMLInputElement>('#blog-tags').value = parseTagList(note.tag_list).join(', ')
    el<HTMLElement>('#blog-panel-status').textContent = ''
}

function applyPreviewMode(): void {
    state.notePreviewOpen = state.previewMode
    const input = el<HTMLTextAreaElement>('#note-editor-input')
    const preview = el<HTMLElement>('#note-preview')
    const btnEdit = el<HTMLButtonElement>('#btn-mode-edit')
    const btnPreview = el<HTMLButtonElement>('#btn-mode-preview')

    btnEdit.className = state.previewMode
        ? 'px-3 py-1 rounded-full font-medium text-g-gray hover:text-g-black transition-colors'
        : 'px-3 py-1 rounded-full font-medium bg-white text-g-black shadow-xs transition-colors'
    btnPreview.className = state.previewMode
        ? 'px-3 py-1 rounded-full font-medium bg-white text-g-black shadow-xs transition-colors'
        : 'px-3 py-1 rounded-full font-medium text-g-gray hover:text-g-black transition-colors'

    if (window.D11NotesEditorShortcuts?.setEditorVisible) {
        window.D11NotesEditorShortcuts.setEditorVisible(!state.previewMode, input)
    } else {
        input.classList.toggle('hidden', state.previewMode)
    }

    preview.classList.toggle('hidden', !state.previewMode)
    if (state.previewMode) {
        const html = marked.parse(getEditorContent() || '*Nothing written yet.*', { breaks: true, gfm: true })
        preview.innerHTML = typeof html === 'string' ? html : ''
    } else {
        window.D11NotesEditorShortcuts?.refresh?.()
    }
}

// ── Note Actions & Autosave ───────────────────────────────────────────────────

async function flushPendingSaves(): Promise<void> {
    if (contentSaveTimer) { clearTimeout(contentSaveTimer); contentSaveTimer = null }
    if (titleSaveTimer) { clearTimeout(titleSaveTimer); titleSaveTimer = null }
    if (state.dirtyContent) await saveActiveNoteContent()
    if (state.dirtyTitle) await saveActiveNoteTitle()
}

async function openNote(noteId: number, opts: { pushMobile?: boolean } = {}): Promise<void> {
    if (state.activeNoteId !== null && state.activeNoteId !== noteId) {
        await flushPendingSaves()
    }
    state.activeNoteId = noteId
    state.dirtyContent = false
    state.dirtyTitle = false
    state.previewMode = false
    if (opts.pushMobile !== false && window.innerWidth < 768) {
        state.mobileEditorOpen = true
        applyPaneLayout()
    }
    renderNotesList()
    renderEditor()
    await loadAttachments(noteId)
}

async function createNewNote(): Promise<void> {
    await flushPendingSaves()
    const channelId = typeof state.selectedFolder === 'number'
        ? state.selectedFolder
        : state.channels[0]?.id
    if (!channelId) return

    if (state.selectedFolder === 'archived') {
        state.selectedFolder = 'all'
    }

    const res = await api('POST', '/api/notes', { channel_id: channelId, content: '' })
    if (!res.ok) {
        alert(await apiError(res))
        return
    }
    const { data: created } = (await res.json()) as { data: NoteItem }
    state.notes.unshift(created)
    await loadChannels()
    await openNote(created.note_id, { pushMobile: true })
    el<HTMLInputElement>('#note-title-input').focus()
}

async function saveActiveNoteContent(): Promise<void> {
    const note = activeNote()
    if (!note) return
    const content = getEditorContent()
    if (content === note.content) {
        state.dirtyContent = false
        setSaveStatus('Saved')
        return
    }

    state.saving = true
    setSaveStatus('Saving…', 'saving')
    try {
        const res = await api('PATCH', `/api/notes/${note.note_id}`, { content })
        if (!res.ok) throw new Error(await apiError(res))
        const { data: updated } = (await res.json()) as { data: NoteItem }
        Object.assign(note, updated)
        state.dirtyContent = false
        setSaveStatus('Saved')
        renderNotesList()
    } catch {
        setSaveStatus('Save failed', 'error')
    } finally {
        state.saving = false
    }
}

async function saveActiveNoteTitle(): Promise<void> {
    const note = activeNote()
    if (!note) return
    const title = el<HTMLInputElement>('#note-title-input').value.trim()
    if (title === (note.title || '')) {
        state.dirtyTitle = false
        return
    }

    setSaveStatus('Saving…', 'saving')
    try {
        const res = await api('PATCH', `/api/notes/${note.note_id}/metadata`, { title })
        if (!res.ok) throw new Error(await apiError(res))
        const { data: updated } = (await res.json()) as { data: NoteItem }
        Object.assign(note, updated)
        state.dirtyTitle = false
        setSaveStatus('Saved')
        renderNotesList()
        renderBlogPanel(note)
    } catch {
        setSaveStatus('Save failed', 'error')
    }
}

function scheduleContentSave(): void {
    state.dirtyContent = true
    setSaveStatus('Unsaved')
    updateWordCount()
    if (state.previewMode) applyPreviewMode()
    if (contentSaveTimer) clearTimeout(contentSaveTimer)
    contentSaveTimer = setTimeout(() => { void saveActiveNoteContent() }, 900)
}

function scheduleTitleSave(): void {
    state.dirtyTitle = true
    setSaveStatus('Unsaved')
    if (titleSaveTimer) clearTimeout(titleSaveTimer)
    titleSaveTimer = setTimeout(() => { void saveActiveNoteTitle() }, 700)
}

// ── Attachments & Drive Picker ────────────────────────────────────────────────

async function loadAttachments(noteId: number): Promise<void> {
    try {
        const res = await api('GET', `/api/notes/${noteId}/attachments`)
        if (!res.ok) return
        const { data } = (await res.json()) as { data: NoteAttachment[] }
        state.attachments = data || []
        const note = activeNote()
        if (note && note.note_id === noteId) {
            note.attachment_count = state.attachments.length
        }
        el<HTMLElement>('#attachments-badge').textContent = String(state.attachments.length)
        renderAttachmentsList()
    } catch {
        // non-critical
    }
}

function renderAttachmentsList(): void {
    const container = el<HTMLElement>('#attachments-list')
    if (state.attachments.length === 0) {
        container.innerHTML = '<p class="text-xs text-g-gray">No files attached yet. Upload, paste an image into the editor, or attach from Drive.</p>'
        return
    }

    container.innerHTML = state.attachments.map((att) => `
        <div class="flex items-center justify-between gap-2 bg-white border border-g-border rounded-[10px] px-3 py-2 text-xs">
            <div class="min-w-0">
                <a href="${escHtml(att.permalink_url)}" target="_blank" rel="noopener noreferrer"
                    class="font-medium text-g-black hover:text-g-blue truncate block">${escHtml(att.filename)}</a>
                <span class="text-[11px] text-g-gray">${escHtml(formatBytes(att.size))}</span>
            </div>
            <div class="flex items-center gap-1.5 flex-shrink-0">
                <button type="button" data-att-insert="${att.attachment_id}"
                    class="px-2 py-0.5 rounded-full border border-g-border hover:border-g-blue text-g-gray hover:text-g-blue">Insert</button>
                <button type="button" data-att-copy="${att.attachment_id}"
                    class="px-2 py-0.5 rounded-full border border-g-border hover:border-g-blue text-g-gray hover:text-g-blue">Copy link</button>
                <button type="button" data-att-delete="${att.attachment_id}"
                    class="px-2 py-0.5 rounded-full border border-red-200 text-red-500 hover:bg-red-50">Remove</button>
            </div>
        </div>
    `).join('')
}

async function uploadAttachmentFiles(
    files: FileList | File[],
    insertIntoEditor = false,
    initialCursor?: unknown,
): Promise<void> {
    const note = activeNote()
    if (!note || !files.length) return

    const statusEl = el<HTMLElement>('#attachment-upload-status')
    statusEl.classList.remove('hidden')

    const input = el<HTMLTextAreaElement>('#note-editor-input')
    let cursor = insertIntoEditor
        ? (initialCursor ?? window.D11NotesEditorShortcuts?.getCursor?.(input) ?? null)
        : null
    let insertedAny = false

    for (const file of Array.from(files)) {
        statusEl.textContent = `Uploading ${file.name}…`
        setSaveStatus('Uploading…', 'saving')
        const form = new FormData()
        form.append('file', file)
        const res = await fetch(`/api/notes/${note.note_id}/attachments`, { method: 'POST', body: form })
        if (!res.ok) {
            const message = `Upload failed: ${await apiError(res)}`
            statusEl.textContent = message
            setSaveStatus('Upload failed', 'error')
            if (!state.attachmentsOpen) alert(message)
            return
        }
        const { data } = (await res.json()) as { data: NoteAttachment }
        if (insertIntoEditor && data.markdown) {
            const nextCursor = cursor
                ? window.D11NotesEditorShortcuts?.insertAtCursor?.(`\n${data.markdown}\n`, input, cursor)
                : null
            if (nextCursor) {
                cursor = nextCursor
            } else {
                const cur = getEditorContent()
                setEditorContent(cur ? `${cur}\n\n${data.markdown}\n` : `${data.markdown}\n`)
            }
            insertedAny = true
            scheduleContentSave()
        }
    }

    statusEl.classList.add('hidden')
    if (!insertedAny) setSaveStatus('Saved')
    await loadAttachments(note.note_id)
    renderNotesList()
    if (insertedAny && state.previewMode) {
        applyPreviewMode()
    }
}

const PASTED_URL_RE = /^https?:\/\/\S+$/i

function extractHtmlAnchorLabel(event: ClipboardEvent, url: string): string | null {
    const html = event.clipboardData?.getData('text/html')
    if (!html) return null
    try {
        const doc = new DOMParser().parseFromString(html, 'text/html')
        const a = doc.querySelector('a[href]')
        const label = a?.textContent?.trim()
        if (label && label !== url && !PASTED_URL_RE.test(label)) {
            return label.replace(/[\[\]]/g, '\\$&')
        }
    } catch {
        // ignore malformed clipboard HTML
    }
    return null
}

function tryConvertPastedUrlToMarkdownLink(event: ClipboardEvent): boolean {
    const text = event.clipboardData?.getData('text/plain')?.trim()
    if (!text || !PASTED_URL_RE.test(text)) return false

    const input = el<HTMLTextAreaElement>('#note-editor-input')
    const cursor = window.D11NotesEditorShortcuts?.getCursor?.(input) as
        | { type?: string; from?: number; to?: number; start?: number; end?: number }
        | null
        | undefined
    if (!cursor) return false

    const start = cursor.type === 'cm6' ? (cursor.from ?? 0) : (cursor.start ?? 0)
    const end = cursor.type === 'cm6' ? (cursor.to ?? 0) : (cursor.end ?? 0)
    const docValue = getEditorContent()

    // Case 1: Paste over highlighted text -> [selection](url)
    if (start !== end) {
        const selected = docValue.slice(start, end)
        if (!selected.trim()) return false
        event.preventDefault()
        window.D11NotesEditorShortcuts?.insertAtCursor?.(`[${selected}](${text})`, input, cursor)
        scheduleContentSave()
        return true
    }

    // Case 2: Bare URL pasted with no selection -> [label](url)
    // Skip if already inside markdown link syntax, angle brackets, quotes, or backticks.
    const prevChar = start > 0 ? docValue[start - 1] : ''
    if (prevChar && '(<"\'`'.includes(prevChar)) return false

    let label = extractHtmlAnchorLabel(event, text)
    if (!label) {
        try {
            label = new URL(text).hostname.replace(/^www\./, '') || text
        } catch {
            label = text
        }
    }

    event.preventDefault()
    window.D11NotesEditorShortcuts?.insertAtCursor?.(`[${label}](${text})`, input, cursor)
    scheduleContentSave()
    return true
}

async function handleEditorPaste(event: ClipboardEvent): Promise<void> {
    const note = activeNote()
    if (!note) return
    if (tryConvertPastedUrlToMarkdownLink(event)) return
    const items = Array.from(event.clipboardData?.items || [])
    const imageFiles = items
        .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
        .map((item) => item.getAsFile())
        .filter((f): f is File => f !== null)

    if (imageFiles.length > 0) {
        event.preventDefault()
        await uploadAttachmentFiles(imageFiles, true)
    }
}

type DriveBrowserItem = {
    drive_item_id: number | null
    kind: 'folder' | 'file'
    display_name: string
    content_type?: string | null
    size?: number | null
    virtual_key?: string
    source?: string
}

type DriveCrumb = { id: number | null; name: string }

const driveBrowser = {
    parentId: null as number | null,
    path: [{ id: null, name: 'My Drive' }] as DriveCrumb[],
    items: [] as DriveBrowserItem[],
    selected: null as DriveBrowserItem | null,
    searchQuery: '',
    insertCursor: null as unknown,
}

const MAX_DRIVE_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024

function isInlineSafeImageType(ct?: string | null): boolean {
    const base = (ct || '').split(';')[0]?.toLowerCase().trim() ?? ''
    return base === 'image/png' || base === 'image/jpeg' || base === 'image/webp' || base === 'image/gif' || base === 'image/avif'
}

function isDrivePdf(ct?: string | null): boolean {
    return Boolean(ct && ct.toLowerCase().includes('pdf'))
}

function isDriveVideo(ct?: string | null): boolean {
    return Boolean(ct && ct.toLowerCase().startsWith('video/'))
}

function isDriveAudio(ct?: string | null): boolean {
    return Boolean(ct && ct.toLowerCase().startsWith('audio/'))
}

function isDriveMarkdown(ct?: string | null, name?: string | null): boolean {
    const c = (ct || '').toLowerCase()
    const n = (name || '').toLowerCase()
    return c.includes('markdown') || n.endsWith('.md') || n.endsWith('.markdown')
}

function isDriveText(ct?: string | null, name?: string | null): boolean {
    const c = (ct || '').toLowerCase()
    const n = (name || '').toLowerCase()
    if (c.startsWith('text/') || c.includes('json') || c.includes('xml') || c.includes('javascript') || c.includes('yaml')) return true
    return /\.(txt|md|json|js|ts|tsx|jsx|css|html|xml|yml|yaml|sql|sh|py|csv|log|toml|ini|env)$/i.test(n)
}

function openDriveModal(): void {
    const note = activeNote()
    if (!note) return
    const input = el<HTMLTextAreaElement>('#note-editor-input')
    driveBrowser.insertCursor = window.D11NotesEditorShortcuts?.getCursor?.(input) ?? null
    driveBrowser.parentId = null
    driveBrowser.path = [{ id: null, name: 'My Drive' }]
    driveBrowser.selected = null
    driveBrowser.searchQuery = ''
    el<HTMLInputElement>('#drive-search').value = ''
    resetDrivePreview()
    el('#modal-drive').classList.remove('hidden')
    void loadDriveBrowser()
    el<HTMLInputElement>('#drive-search').focus()
}

function closeDriveModal(): void {
    driveBrowser.selected = null
    resetDrivePreview()
    el('#modal-drive').classList.add('hidden')
}

function resetDrivePreview(message = 'Select a file on the left to preview it before inserting.'): void {
    el('#drive-preview-body').innerHTML = `<div class="m-auto text-center text-xs text-g-gray px-4">${escHtml(message)}</div>`
    el('#drive-preview-footer').classList.add('hidden')
}

function renderDriveBreadcrumbs(): void {
    const host = el<HTMLElement>('#drive-breadcrumbs')
    if (driveBrowser.searchQuery.trim()) {
        host.innerHTML = `<span class="font-medium text-g-black">Search results for “${escHtml(driveBrowser.searchQuery.trim())}”</span>`
        return
    }
    host.innerHTML = driveBrowser.path.map((crumb, idx) => {
        const isLast = idx === driveBrowser.path.length - 1
        const sep = idx > 0 ? '<span class="text-g-border">/</span>' : ''
        if (isLast) {
            return `${sep}<span class="font-semibold text-g-black">${escHtml(crumb.name)}</span>`
        }
        return `${sep}<button type="button" data-drive-crumb="${idx}" class="hover:text-g-blue hover:underline">${escHtml(crumb.name)}</button>`
    }).join('')
}

function renderDriveBrowserList(): void {
    const listEl = el<HTMLElement>('#drive-picker-list')
    const items = driveBrowser.items
    if (!items.length) {
        listEl.innerHTML = '<p class="text-xs text-g-gray py-8 text-center">No files or folders here.</p>'
        return
    }

    listEl.innerHTML = items.map((item) => {
        const isFolder = item.kind === 'folder'
        const isSelected = !isFolder && driveBrowser.selected?.drive_item_id === item.drive_item_id
        const icon = isFolder
            ? '<span class="text-g-blue text-sm flex-shrink-0">📁</span>'
            : isInlineSafeImageType(item.content_type)
                ? '<span class="text-emerald-600 text-sm flex-shrink-0">🖼️</span>'
                : isDrivePdf(item.content_type)
                    ? '<span class="text-red-500 text-sm flex-shrink-0">📄</span>'
                    : '<span class="text-g-gray text-sm flex-shrink-0">📎</span>'
        return `
            <button type="button" data-drive-item="${item.drive_item_id}" data-drive-kind="${item.kind}"
                class="w-full text-left flex items-center gap-2.5 px-3 py-2 rounded-[10px] border transition-colors ${
                    isSelected
                        ? 'bg-blue-50/80 border-g-blue text-g-black'
                        : 'bg-white border-transparent hover:bg-[#F8F9FA] hover:border-g-border text-g-black'
                }">
                ${icon}
                <div class="min-w-0 flex-1">
                    <p class="text-xs font-medium truncate">${escHtml(item.display_name)}</p>
                    ${isFolder ? '<p class="text-[11px] text-g-gray">Folder</p>' : `<p class="text-[11px] text-g-gray">${escHtml(formatBytes(item.size ?? 0))}</p>`}
                </div>
                ${isFolder ? '<span class="text-xs text-g-gray">›</span>' : ''}
            </button>`
    }).join('')
}

async function loadDriveBrowser(): Promise<void> {
    renderDriveBreadcrumbs()
    const listEl = el<HTMLElement>('#drive-picker-list')
    listEl.innerHTML = '<p class="text-xs text-g-gray py-8 text-center">Loading Drive…</p>'

    const q = driveBrowser.searchQuery.trim()
    const endpoint = q
        ? `/api/drive/search?q=${encodeURIComponent(q)}`
        : driveBrowser.parentId !== null
            ? `/api/drive/tree?parent_id=${driveBrowser.parentId}`
            : '/api/drive/tree'

    const res = await api('GET', endpoint)
    if (!res.ok) {
        listEl.innerHTML = `<p class="text-xs text-red-500 py-8 text-center">${escHtml(await apiError(res))}</p>`
        return
    }
    const { data } = (await res.json()) as { data: DriveBrowserItem[] }
    const filtered = (data || []).filter((it) => Boolean(it.drive_item_id) && it.source !== 'virtual')
    // Folders first, then files alphabetically
    filtered.sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1
        return a.display_name.localeCompare(b.display_name, undefined, { sensitivity: 'base' })
    })
    driveBrowser.items = filtered
    renderDriveBrowserList()
}

function renderDrivePreviewUnsupported(bodyEl: HTMLElement, item: DriveBrowserItem, msg = 'Preview is not supported for this file type.'): void {
    bodyEl.innerHTML = `
        <div class="m-auto w-full max-w-sm bg-white border border-g-border rounded-[14px] p-6 text-center">
            <p class="text-sm font-semibold text-g-black break-words">${escHtml(item.display_name)}</p>
            <p class="text-xs text-g-gray mt-1">${escHtml(item.content_type || 'File')} · ${escHtml(formatBytes(item.size ?? 0))}</p>
            <p class="text-xs text-g-gray mt-3">${escHtml(msg)}</p>
            <p class="text-[11px] text-g-gray/80 mt-2">You can still insert its markdown link into your note below.</p>
        </div>`
}

async function previewDriveItem(item: DriveBrowserItem): Promise<void> {
    if (item.kind !== 'file' || !item.drive_item_id) return
    driveBrowser.selected = item
    renderDriveBrowserList()

    const bodyEl = el<HTMLElement>('#drive-preview-body')
    const footerEl = el<HTMLElement>('#drive-preview-footer')
    const openLink = el<HTMLAnchorElement>('#drive-preview-open')
    const insertBtn = el<HTMLButtonElement>('#btn-drive-insert')

    el<HTMLElement>('#drive-preview-name').textContent = item.display_name
    el<HTMLElement>('#drive-preview-meta').textContent = `${item.content_type || 'File'} · ${formatBytes(item.size ?? 0)}`
    insertBtn.disabled = false
    insertBtn.textContent = 'Insert into Note'
    openLink.classList.add('hidden')
    footerEl.classList.remove('hidden')
    bodyEl.innerHTML = '<div class="m-auto text-xs text-g-gray">Loading preview…</div>'

    const res = await api('GET', `/api/drive/items/${item.drive_item_id}/download`)
    if (!res.ok) {
        renderDrivePreviewUnsupported(bodyEl, item, await apiError(res))
        return
    }
    if (driveBrowser.selected?.drive_item_id !== item.drive_item_id) return

    const { data: urls } = (await res.json()) as { data: { url: string; inline_url: string; filename: string } }

    if (isInlineSafeImageType(item.content_type)) {
        openLink.href = urls.inline_url
        openLink.classList.remove('hidden')
        bodyEl.innerHTML = `<div class="m-auto flex items-center justify-center w-full">
            <img id="drive-preview-img" src="${escHtml(urls.inline_url)}" alt="${escHtml(item.display_name)}"
                class="max-h-[58dvh] max-w-full rounded-[12px] object-contain bg-white shadow-xs">
        </div>`
        el<HTMLImageElement>('#drive-preview-img').addEventListener('error', () => {
            renderDrivePreviewUnsupported(bodyEl, item, 'Your browser could not display this image inline.')
        })
        return
    }

    if (isDrivePdf(item.content_type)) {
        openLink.href = urls.inline_url
        openLink.classList.remove('hidden')
        bodyEl.innerHTML = `<iframe src="${escHtml(urls.inline_url)}" title="${escHtml(item.display_name)}"
            class="w-full flex-1 min-h-[45dvh] rounded-[12px] border border-g-border bg-white"></iframe>`
        return
    }

    if (isDriveVideo(item.content_type)) {
        openLink.href = urls.inline_url
        openLink.classList.remove('hidden')
        bodyEl.innerHTML = `<div class="m-auto flex items-center justify-center w-full">
            <video controls playsinline src="${escHtml(urls.inline_url)}"
                class="max-h-[58dvh] max-w-full rounded-[12px] bg-black"></video>
        </div>`
        return
    }

    if (isDriveAudio(item.content_type)) {
        openLink.href = urls.inline_url
        openLink.classList.remove('hidden')
        bodyEl.innerHTML = `<div class="m-auto w-full max-w-sm bg-white border border-g-border rounded-[14px] p-5 text-center">
            <p class="text-xs font-semibold text-g-black truncate mb-3">${escHtml(item.display_name)}</p>
            <audio controls src="${escHtml(urls.inline_url)}" class="w-full"></audio>
        </div>`
        return
    }

    if (isDriveMarkdown(item.content_type, item.display_name)) {
        if ((item.size ?? 0) > MAX_DRIVE_TEXT_PREVIEW_BYTES) {
            renderDrivePreviewUnsupported(bodyEl, item, 'File is too large to preview inline.')
            return
        }
        const text = await fetch(urls.inline_url).then((r) => r.text())
        if (driveBrowser.selected?.drive_item_id !== item.drive_item_id) return
        const html = marked.parse(text, { breaks: true, gfm: true })
        bodyEl.innerHTML = `<div class="markdown-body bg-white border border-g-border rounded-[12px] p-4 text-xs">${typeof html === 'string' ? html : ''}</div>`
        return
    }

    if (isDriveText(item.content_type, item.display_name)) {
        if ((item.size ?? 0) > MAX_DRIVE_TEXT_PREVIEW_BYTES) {
            renderDrivePreviewUnsupported(bodyEl, item, 'File is too large to preview inline.')
            return
        }
        const text = await fetch(urls.inline_url).then((r) => r.text())
        if (driveBrowser.selected?.drive_item_id !== item.drive_item_id) return
        bodyEl.innerHTML = `<pre class="text-xs font-mono text-g-black bg-white border border-g-border rounded-[12px] p-3.5 overflow-x-auto whitespace-pre-wrap break-words">${escHtml(text)}</pre>`
        return
    }

    renderDrivePreviewUnsupported(bodyEl, item)
}

async function insertSelectedDriveItem(): Promise<void> {
    const item = driveBrowser.selected
    const note = activeNote()
    if (!item?.drive_item_id || !note) return

    const btn = el<HTMLButtonElement>('#btn-drive-insert')
    btn.disabled = true
    btn.textContent = 'Inserting…'

    const res = await api('POST', `/api/drive/items/${item.drive_item_id}/attach-to-note`, {
        note_id: note.note_id,
        append: false,
    })
    if (!res.ok) {
        alert(await apiError(res))
        btn.disabled = false
        btn.textContent = 'Insert into Note'
        return
    }

    const { data } = (await res.json()) as { data: { markdown?: string } }
    const cursor = driveBrowser.insertCursor
    closeDriveModal()

    if (data?.markdown) {
        const input = el<HTMLTextAreaElement>('#note-editor-input')
        if (window.D11NotesEditorShortcuts?.insertAtCursor) {
            window.D11NotesEditorShortcuts.insertAtCursor(`\n${data.markdown}\n`, input, cursor)
        } else {
            const cur = getEditorContent()
            setEditorContent(cur ? `${cur}\n\n${data.markdown}` : data.markdown)
        }
        scheduleContentSave()
    }

    await loadAttachments(note.note_id)
    renderNotesList()
}

function isNoteAttachmentUrl(rawUrl: string): boolean {
    try {
        const parsed = new URL(rawUrl, location.origin)
        return parsed.origin === location.origin && parsed.pathname.startsWith('/api/notes/attachments/p/')
    } catch {
        return false
    }
}

function toInlineAttachmentUrl(rawUrl: string): string {
    try {
        const parsed = new URL(rawUrl, location.origin)
        parsed.searchParams.set('inline', '1')
        return parsed.toString()
    } catch {
        return rawUrl.includes('?') ? `${rawUrl}&inline=1` : `${rawUrl}?inline=1`
    }
}

function openNoteAttachmentInLightbox(rawUrl: string, fallbackTitle: string): void {
    let targetPath = rawUrl
    try {
        targetPath = new URL(rawUrl, location.origin).pathname
    } catch { /* keep raw */ }

    const items: LightboxItem[] = state.attachments.map((att) => ({
        title: att.filename,
        filename: att.filename,
        contentType: att.content_type,
        size: att.size,
        inlineUrl: toInlineAttachmentUrl(att.permalink_url),
        downloadUrl: att.permalink_url,
    }))

    const idx = state.attachments.findIndex((att) => {
        try {
            return new URL(att.permalink_url, location.origin).pathname === targetPath
        } catch {
            return att.permalink_url === rawUrl
        }
    })

    if (idx !== -1) {
        openLightbox(items, idx)
        return
    }

    const cleanName = fallbackTitle.replace(/^📄\s*/, '').trim() || 'Attachment'
    openLightbox([{
        title: cleanName,
        filename: cleanName,
        inlineUrl: toInlineAttachmentUrl(rawUrl),
        downloadUrl: rawUrl,
    }], 0)
}

// ── Event Wiring ──────────────────────────────────────────────────────────────

function bindEvents(): void {
    // Sidebar toggles
    el('#btn-toggle-folders').addEventListener('click', () => {
        if (state.focusMode) {
            state.focusMode = false
            state.foldersCollapsed = false
        } else {
            state.foldersCollapsed = !state.foldersCollapsed
        }
        localStorage.setItem('lumin_notes_folders_collapsed', state.foldersCollapsed ? '1' : '0')
        localStorage.setItem('lumin_notes_focus_mode', state.focusMode ? '1' : '0')
        applyPaneLayout()
    })

    el('#btn-toggle-focus').addEventListener('click', () => {
        state.focusMode = !state.focusMode
        localStorage.setItem('lumin_notes_focus_mode', state.focusMode ? '1' : '0')
        applyPaneLayout()
    })

    el('#btn-mobile-folders').addEventListener('click', () => openMobileFoldersDrawer(true))
    el('#btn-close-folders').addEventListener('click', () => openMobileFoldersDrawer(false))
    el('#folders-scrim').addEventListener('click', () => openMobileFoldersDrawer(false))

    el('#btn-mobile-back').addEventListener('click', async () => {
        await flushPendingSaves()
        state.mobileEditorOpen = false
        applyPaneLayout()
    })

    // Search
    el<HTMLInputElement>('#notes-search').addEventListener('input', (e) => {
        state.searchQuery = (e.target as HTMLInputElement).value
        if (searchTimer) clearTimeout(searchTimer)
        searchTimer = setTimeout(() => { void loadNotes(state.activeNoteId) }, 250)
    })

    // New Note
    el('#btn-new-note').addEventListener('click', () => { void createNewNote() })
    el('#btn-empty-new-note').addEventListener('click', () => { void createNewNote() })

    // Folder selection
    el('#folders-list').addEventListener('click', async (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-folder]')
        if (!btn) return
        await flushPendingSaves()
        const raw = btn.dataset.folder!
        state.selectedFolder = raw === 'all' || raw === 'archived' ? raw : Number(raw)
        state.mobileEditorOpen = false
        openMobileFoldersDrawer(false)
        renderFolders()
        applyPaneLayout()
        await loadNotes(null)
    })

    // List filter pills
    el('#list-filter-pills').addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-filter]')
        if (!btn) return
        state.listFilter = btn.dataset.filter as ListFilter
        document.querySelectorAll<HTMLButtonElement>('.list-filter-btn').forEach((b) => {
            const active = b.dataset.filter === state.listFilter
            b.className = 'list-filter-btn text-[11px] font-medium px-2.5 py-1 rounded-full border ' + (
                active ? 'border-g-blue text-g-blue bg-blue-50/70' : 'border-g-border text-g-gray bg-white hover:border-g-blue'
            )
        })
        renderNotesList()
    })

    // Note selection
    el('#notes-list').addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-note-id]')
        if (!btn) return
        const id = Number(btn.dataset.noteId)
        if (Number.isInteger(id)) void openNote(id, { pushMobile: true })
    })

    // New folder modal
    const modalFolder = el<HTMLElement>('#modal-folder')
    const folderNameInput = el<HTMLInputElement>('#new-folder-name')
    const folderError = el<HTMLElement>('#new-folder-error')
    el('#btn-new-folder').addEventListener('click', () => {
        folderNameInput.value = ''
        folderError.classList.add('hidden')
        modalFolder.classList.remove('hidden')
        folderNameInput.focus()
    })
    el('#btn-cancel-folder').addEventListener('click', () => modalFolder.classList.add('hidden'))
    el('#form-new-folder').addEventListener('submit', async (e) => {
        e.preventDefault()
        folderError.classList.add('hidden')
        const name = folderNameInput.value.trim()
        if (!name) return
        const res = await api('POST', '/api/notes/channels', { name })
        if (!res.ok) {
            folderError.textContent = await apiError(res)
            folderError.classList.remove('hidden')
            return
        }
        const { data: created } = (await res.json()) as { data: NoteChannel }
        modalFolder.classList.add('hidden')
        state.selectedFolder = created.id
        await loadChannels()
        await loadNotes(null)
    })

    // Editor title + fallback textarea
    el<HTMLInputElement>('#note-title-input').addEventListener('input', scheduleTitleSave)
    el<HTMLInputElement>('#note-title-input').addEventListener('blur', () => { void saveActiveNoteTitle() })
    el<HTMLTextAreaElement>('#note-editor-input').addEventListener('input', scheduleContentSave)
    el<HTMLTextAreaElement>('#note-editor-input').addEventListener('blur', () => { void saveActiveNoteContent() })

    // Move folder
    el<HTMLSelectElement>('#editor-folder-select').addEventListener('change', async (e) => {
        const note = activeNote()
        if (!note) return
        const channel_id = Number((e.target as HTMLSelectElement).value)
        const res = await api('POST', `/api/notes/${note.note_id}/move`, { channel_id })
        if (!res.ok) { alert(await apiError(res)); return }
        note.channel_id = channel_id
        await loadChannels()
        if (typeof state.selectedFolder === 'number' && state.selectedFolder !== channel_id) {
            await loadNotes(null)
        }
    })

    // Edit / Preview
    el('#btn-mode-edit').addEventListener('click', () => { state.previewMode = false; applyPreviewMode() })
    el('#btn-mode-preview').addEventListener('click', () => { state.previewMode = true; applyPreviewMode() })

    // Open clicked attachment links & images inside /notes Preview in the universal lightbox
    el('#note-preview').addEventListener('click', (e) => {
        const target = e.target as HTMLElement
        const link = target.closest<HTMLAnchorElement>('a[href]')
        if (link) {
            const href = link.getAttribute('href') || ''
            if (isNoteAttachmentUrl(href)) {
                e.preventDefault()
                openNoteAttachmentInLightbox(href, link.textContent?.trim() || '')
                return
            }
        }
        const img = target.closest<HTMLImageElement>('img[src]')
        if (img) {
            const src = img.getAttribute('src') || ''
            if (isNoteAttachmentUrl(src)) {
                e.preventDefault()
                openNoteAttachmentInLightbox(src, img.alt || '')
            } else if (src) {
                e.preventDefault()
                const label = img.alt || 'Image'
                openLightbox([{
                    title: label,
                    filename: label,
                    contentType: 'image/png',
                    inlineUrl: src,
                    downloadUrl: src,
                }], 0)
            }
        }
    })

    // Pin / Unpin
    el('#btn-pin-note').addEventListener('click', async () => {
        const note = activeNote()
        if (!note) return
        const res = await api('POST', `/api/notes/${note.note_id}/pin`, { pinned: note.pinned !== 1 })
        if (!res.ok) { alert(await apiError(res)); return }
        const { data: updated } = (await res.json()) as { data: NoteItem }
        Object.assign(note, updated)
        renderEditor()
        renderNotesList()
    })

    // Archive / Restore
    el('#btn-archive-note').addEventListener('click', async () => {
        const note = activeNote()
        if (!note) return
        await flushPendingSaves()
        const nextArchived = note.is_archived !== 1
        const res = await api('POST', `/api/notes/${note.note_id}/archive`, { is_archived: nextArchived })
        if (!res.ok) { alert(await apiError(res)); return }
        await loadChannels()
        await loadNotes(null)
    })

    // Permanent delete (archived notes only)
    el('#btn-delete-note').addEventListener('click', async () => {
        const note = activeNote()
        if (!note || note.is_archived !== 1) return
        if (!confirm('Permanently delete this archived note? This cannot be undone.')) return
        const res = await api('DELETE', `/api/notes/${note.note_id}`)
        if (!res.ok) { alert(await apiError(res)); return }
        await loadChannels()
        await loadNotes(null)
    })

    // Attachments panel & actions
    el('#btn-toggle-attachments').addEventListener('click', () => {
        state.attachmentsOpen = !state.attachmentsOpen
        el('#panel-attachments').classList.toggle('hidden', !state.attachmentsOpen)
    })

    const fileInput = el<HTMLInputElement>('#attachment-file-input')
    el('#btn-upload-attachment').addEventListener('click', () => fileInput.click())
    fileInput.addEventListener('change', () => {
        if (fileInput.files?.length) {
            void uploadAttachmentFiles(fileInput.files, false)
            fileInput.value = ''
        }
    })

    // Mobile direct camera photo upload + insert into note
    const cameraInput = el<HTMLInputElement>('#note-camera-input')
    let cameraInsertCursor: unknown = null
    el('#btn-note-camera').addEventListener('click', () => {
        if (!activeNote()) return
        const input = el<HTMLTextAreaElement>('#note-editor-input')
        cameraInsertCursor = window.D11NotesEditorShortcuts?.getCursor?.(input) ?? null
        cameraInput.click()
    })
    cameraInput.addEventListener('change', () => {
        const files = cameraInput.files
        const cursor = cameraInsertCursor
        cameraInsertCursor = null
        if (files?.length) {
            void uploadAttachmentFiles(files, true, cursor)
            cameraInput.value = ''
        }
    })

    // Drag & drop upload onto editor
    const dropZone = el<HTMLElement>('#editor-drop-zone')
    dropZone.addEventListener('dragover', (e) => { e.preventDefault() })
    dropZone.addEventListener('drop', (e) => {
        e.preventDefault()
        if (e.dataTransfer?.files?.length) {
            void uploadAttachmentFiles(e.dataTransfer.files, true)
        }
    })

    el('#attachments-list').addEventListener('click', async (e) => {
        const target = e.target as HTMLElement
        const note = activeNote()
        if (!note) return

        const previewLink = target.closest<HTMLAnchorElement>('a[href*="/api/notes/attachments/p/"]')
        if (previewLink) {
            e.preventDefault()
            openNoteAttachmentInLightbox(previewLink.getAttribute('href') || previewLink.href, previewLink.textContent?.trim() || '')
            return
        }

        const insertBtn = target.closest<HTMLButtonElement>('[data-att-insert]')
        if (insertBtn) {
            const att = state.attachments.find((a) => a.attachment_id === Number(insertBtn.dataset.attInsert))
            if (att) {
                const input = el<HTMLTextAreaElement>('#note-editor-input')
                window.D11NotesEditorShortcuts?.insertAtCursor?.(`\n${att.markdown}\n`, input)
                scheduleContentSave()
            }
            return
        }

        const copyBtn = target.closest<HTMLButtonElement>('[data-att-copy]')
        if (copyBtn) {
            const att = state.attachments.find((a) => a.attachment_id === Number(copyBtn.dataset.attCopy))
            if (att) {
                await navigator.clipboard.writeText(att.permalink_url)
                copyBtn.textContent = 'Copied!'
                setTimeout(() => { copyBtn.textContent = 'Copy link' }, 1500)
            }
            return
        }

        const delBtn = target.closest<HTMLButtonElement>('[data-att-delete]')
        if (delBtn) {
            const attId = Number(delBtn.dataset.attDelete)
            if (!confirm('Remove this attachment from the note?')) return
            const res = await api('DELETE', `/api/notes/${note.note_id}/attachments/${attId}`)
            if (!res.ok) { alert(await apiError(res)); return }
            await loadAttachments(note.note_id)
            renderNotesList()
        }
    })

    // Drive browser & preview modal
    const modalDrive = el<HTMLElement>('#modal-drive')
    const driveSearch = el<HTMLInputElement>('#drive-search')
    el('#btn-attach-drive').addEventListener('click', openDriveModal)
    el('#btn-toolbar-drive').addEventListener('click', openDriveModal)
    el('#btn-close-drive').addEventListener('click', closeDriveModal)
    modalDrive.addEventListener('click', (e) => {
        if (e.target === e.currentTarget) closeDriveModal()
    })
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !modalDrive.classList.contains('hidden')) {
            closeDriveModal()
        }
    })
    driveSearch.addEventListener('input', () => {
        driveBrowser.searchQuery = driveSearch.value
        driveBrowser.selected = null
        resetDrivePreview()
        if (driveSearchTimer) clearTimeout(driveSearchTimer)
        driveSearchTimer = setTimeout(() => { void loadDriveBrowser() }, 250)
    })
    el('#drive-breadcrumbs').addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-drive-crumb]')
        if (!btn) return
        const idx = Number(btn.dataset.driveCrumb)
        if (!Number.isInteger(idx) || idx < 0 || idx >= driveBrowser.path.length) return
        driveBrowser.path = driveBrowser.path.slice(0, idx + 1)
        driveBrowser.parentId = driveBrowser.path[idx]!.id
        driveBrowser.selected = null
        resetDrivePreview()
        void loadDriveBrowser()
    })
    el('#drive-picker-list').addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-drive-item]')
        if (!btn) return
        const id = Number(btn.dataset.driveItem)
        const item = driveBrowser.items.find((it) => it.drive_item_id === id)
        if (!item) return
        if (item.kind === 'folder') {
            driveBrowser.parentId = item.drive_item_id
            driveBrowser.path.push({ id: item.drive_item_id, name: item.display_name })
            driveBrowser.searchQuery = ''
            driveSearch.value = ''
            driveBrowser.selected = null
            resetDrivePreview()
            void loadDriveBrowser()
            return
        }
        void previewDriveItem(item)
    })
    el('#drive-picker-list').addEventListener('dblclick', (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-drive-item]')
        if (!btn || btn.dataset.driveKind !== 'file') return
        const id = Number(btn.dataset.driveItem)
        const item = driveBrowser.items.find((it) => it.drive_item_id === id)
        if (!item) return
        driveBrowser.selected = item
        void insertSelectedDriveItem()
    })
    el('#btn-drive-insert').addEventListener('click', () => { void insertSelectedDriveItem() })

    // Blog panel
    el('#btn-toggle-blog').addEventListener('click', () => {
        state.blogOpen = !state.blogOpen
        el('#panel-blog').classList.toggle('hidden', !state.blogOpen)
    })

    el('#btn-save-blog-meta').addEventListener('click', async () => {
        const note = activeNote()
        if (!note) return
        const statusEl = el<HTMLElement>('#blog-panel-status')
        statusEl.textContent = 'Saving metadata…'
        const tag_list = el<HTMLInputElement>('#blog-tags').value
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean)
        const res = await api('PATCH', `/api/notes/${note.note_id}/metadata`, {
            title: el<HTMLInputElement>('#note-title-input').value.trim(),
            slug: el<HTMLInputElement>('#blog-slug').value.trim() || undefined,
            excerpt: el<HTMLInputElement>('#blog-excerpt').value.trim(),
            tag_list,
        })
        if (!res.ok) {
            statusEl.textContent = await apiError(res)
            return
        }
        const { data: updated } = (await res.json()) as { data: NoteItem }
        Object.assign(note, updated)
        renderBlogPanel(note)
        renderNotesList()
        statusEl.textContent = 'Metadata saved.'
    })

    el('#btn-blog-toggle-draft').addEventListener('click', async () => {
        const note = activeNote()
        if (!note) return
        await flushPendingSaves()
        const nextBlog = note.is_blog !== 1
        const res = await api('PATCH', `/api/notes/${note.note_id}/blog`, {
            is_blog: nextBlog,
            is_published: false,
        })
        if (!res.ok) { alert(await apiError(res)); return }
        const { data: updated } = (await res.json()) as { data: NoteItem }
        Object.assign(note, updated)
        renderBlogPanel(note)
        renderNotesList()
    })

    el('#btn-blog-toggle-publish').addEventListener('click', async () => {
        const note = activeNote()
        if (!note) return
        await flushPendingSaves()
        const nextPub = !(note.is_blog === 1 && note.is_published === 1)
        const res = await api('PATCH', `/api/notes/${note.note_id}/blog`, {
            is_blog: true,
            is_published: nextPub,
        })
        if (!res.ok) { alert(await apiError(res)); return }
        const { data: updated } = (await res.json()) as { data: NoteItem }
        Object.assign(note, updated)
        renderBlogPanel(note)
        renderNotesList()
    })

    // Cmd/Ctrl+S manual save
    window.addEventListener('keydown', (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
            e.preventDefault()
            void flushPendingSaves()
        }
    })
}

// ── Boot ──────────────────────────────────────────────────────────────────────

async function boot(): Promise<void> {
    initSuiteMenu('notes')
    const user = await requireUser()
    if (!user) return

    state.user = user
    applyUserToHeader(user)
    if (user.is_admin === 1) {
        el('#filter-blog-btn').classList.remove('hidden')
    }

    if (!editorReady && window.D11NotesEditorShortcuts?.init) {
        editorReady = true
        window.D11NotesEditorShortcuts.init({
            state: state as unknown as Record<string, unknown>,
            input: el<HTMLTextAreaElement>('#note-editor-input'),
            titleInput: el<HTMLInputElement>('#note-title-input'),
            onEditorPaste: (event) => { void handleEditorPaste(event) },
            onEditorInput: scheduleContentSave,
            onEditorBlur: () => { void saveActiveNoteContent() },
            enableCustomShortcuts: false,
        })
    }

    bindEvents()

    const params = new URLSearchParams(location.search)
    const deepNoteId = params.get('noteId') ? Number.parseInt(params.get('noteId')!, 10) : null

    await loadChannels()
    el('#loading').classList.add('hidden')
    el('#workspace').classList.remove('hidden')
    applyPaneLayout()
    await loadNotes(Number.isInteger(deepNoteId) ? deepNoteId : undefined)
}

void boot()
