import { marked } from 'marked'
import { escHtml } from './dom.ts'

export type LightboxItem = {
    title: string
    filename: string
    contentType?: string | null
    size?: number | null
    inlineUrl: string
    downloadUrl: string
}

const MAX_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024

let modalEl: HTMLElement | null = null
let activeItems: LightboxItem[] = []
let activeIndex = -1
let renderToken = 0

function formatBytes(bytes: number | null | undefined): string {
    if (bytes === null || bytes === undefined || Number.isNaN(bytes)) return ''
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function isInlineSafeImage(ct?: string | null, name?: string | null): boolean {
    const base = (ct || '').split(';')[0]?.toLowerCase().trim() ?? ''
    if (base === 'image/png' || base === 'image/jpeg' || base === 'image/webp' || base === 'image/gif' || base === 'image/avif') {
        return true
    }
    return !base && /\.(png|jpe?g|webp|gif|avif)$/i.test(name || '')
}

function isPdf(ct?: string | null, name?: string | null): boolean {
    const c = (ct || '').toLowerCase()
    return c.includes('pdf') || (!c && /\.pdf$/i.test(name || ''))
}

function isVideo(ct?: string | null, name?: string | null): boolean {
    const c = (ct || '').toLowerCase()
    return c.startsWith('video/') || (!c && /\.(mp4|webm|mov|ogv)$/i.test(name || ''))
}

function isAudio(ct?: string | null, name?: string | null): boolean {
    const c = (ct || '').toLowerCase()
    return c.startsWith('audio/') || (!c && /\.(mp3|m4a|wav|ogg|aac|flac)$/i.test(name || ''))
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

function ensureModal(): HTMLElement {
    if (modalEl) return modalEl

    const wrapper = document.createElement('div')
    wrapper.id = 'lumin-lightbox'
    wrapper.className = 'hidden fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-center justify-center p-2 sm:p-6'
    wrapper.innerHTML = `
        <div class="bg-white border border-g-border rounded-[20px] w-full max-w-5xl max-h-[92dvh] shadow-2xl flex flex-col overflow-hidden">
            <div class="flex items-center justify-between gap-3 px-4 sm:px-5 py-3 border-b border-g-border bg-[#FAFAFA]">
                <div class="min-w-0">
                    <h3 data-lb-title class="text-sm font-semibold text-g-black truncate"></h3>
                    <p data-lb-meta class="text-[11px] text-g-gray truncate"></p>
                </div>
                <div class="flex items-center gap-1.5 sm:gap-2 flex-shrink-0">
                    <button data-lb-prev type="button" title="Previous (←)"
                        class="hidden p-1.5 rounded-full border border-g-border bg-white text-g-gray hover:text-g-black hover:border-g-blue transition-colors">
                        <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 19l-7-7 7-7" />
                        </svg>
                    </button>
                    <button data-lb-next type="button" title="Next (→)"
                        class="hidden p-1.5 rounded-full border border-g-border bg-white text-g-gray hover:text-g-black hover:border-g-blue transition-colors">
                        <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7" />
                        </svg>
                    </button>
                    <a data-lb-open href="#" target="_blank" rel="noopener noreferrer"
                        class="hidden text-xs font-medium text-g-blue hover:underline px-2 py-1">Open ↗</a>
                    <a data-lb-download href="#" download
                        class="text-xs font-medium bg-g-blue hover:bg-blue-600 text-white px-3.5 py-1.5 rounded-full transition-colors">Download</a>
                    <button data-lb-close type="button" title="Close (Esc)"
                        class="p-1.5 rounded-full text-g-gray hover:bg-gray-200/70">
                        <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
                        </svg>
                    </button>
                </div>
            </div>
            <div data-lb-body class="flex-1 overflow-auto p-4 sm:p-6 bg-[#F8F9FA] flex flex-col"></div>
        </div>`

    document.body.appendChild(wrapper)

    wrapper.addEventListener('click', (e) => {
        if (e.target === wrapper) closeLightbox()
    })
    wrapper.querySelector<HTMLButtonElement>('[data-lb-close]')!.addEventListener('click', closeLightbox)
    wrapper.querySelector<HTMLButtonElement>('[data-lb-prev]')!.addEventListener('click', () => stepLightbox(-1))
    wrapper.querySelector<HTMLButtonElement>('[data-lb-next]')!.addEventListener('click', () => stepLightbox(1))

    document.addEventListener('keydown', (e) => {
        if (!modalEl || modalEl.classList.contains('hidden')) return
        if (e.key === 'Escape') {
            closeLightbox()
        } else if (e.key === 'ArrowLeft') {
            e.preventDefault()
            stepLightbox(-1)
        } else if (e.key === 'ArrowRight') {
            e.preventDefault()
            stepLightbox(1)
        }
    })

    modalEl = wrapper
    return wrapper
}

export function closeLightbox(): void {
    renderToken += 1
    activeItems = []
    activeIndex = -1
    if (!modalEl) return
    modalEl.querySelector<HTMLElement>('[data-lb-body]')!.innerHTML = ''
    modalEl.classList.add('hidden')
}

function stepLightbox(delta: -1 | 1): void {
    const next = activeIndex + delta
    if (next < 0 || next >= activeItems.length) return
    activeIndex = next
    void renderCurrentItem()
}

function renderUnsupported(bodyEl: HTMLElement, item: LightboxItem, message = 'Preview is not supported for this file type.'): void {
    const meta = [item.contentType || 'Unknown file type', formatBytes(item.size)].filter(Boolean).join(' · ')
    bodyEl.innerHTML = `
        <div class="m-auto w-full max-w-md bg-white border border-g-border rounded-[16px] p-6 sm:p-8 text-center shadow-xs">
            <div class="w-12 h-12 mx-auto mb-3 rounded-[14px] bg-gray-100 text-g-gray flex items-center justify-center">
                <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"
                        d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
                </svg>
            </div>
            <p class="text-sm font-semibold text-g-black break-words">${escHtml(item.title)}</p>
            <p class="text-xs text-g-gray mt-1">${escHtml(meta)}</p>
            <p class="text-xs text-g-gray mt-4">${escHtml(message)}</p>
            <a href="${escHtml(item.downloadUrl)}" download="${escHtml(item.filename)}"
                class="inline-flex items-center gap-2 mt-5 text-xs font-semibold bg-g-blue hover:bg-blue-600 text-white px-5 py-2.5 rounded-full transition-colors">
                Download File
            </a>
        </div>`
}

async function renderCurrentItem(): Promise<void> {
    const modal = ensureModal()
    const item = activeItems[activeIndex]
    if (!item) return

    const token = ++renderToken
    const titleEl = modal.querySelector<HTMLElement>('[data-lb-title]')!
    const metaEl = modal.querySelector<HTMLElement>('[data-lb-meta]')!
    const bodyEl = modal.querySelector<HTMLElement>('[data-lb-body]')!
    const openLink = modal.querySelector<HTMLAnchorElement>('[data-lb-open]')!
    const dlLink = modal.querySelector<HTMLAnchorElement>('[data-lb-download]')!
    const prevBtn = modal.querySelector<HTMLButtonElement>('[data-lb-prev]')!
    const nextBtn = modal.querySelector<HTMLButtonElement>('[data-lb-next]')!

    titleEl.textContent = item.title
    metaEl.textContent = [item.contentType || 'File', formatBytes(item.size)].filter(Boolean).join(' · ')
    dlLink.href = item.downloadUrl
    dlLink.download = item.filename
    openLink.classList.add('hidden')

    const showNav = activeItems.length > 1
    prevBtn.classList.toggle('hidden', !showNav)
    nextBtn.classList.toggle('hidden', !showNav)
    if (showNav) {
        prevBtn.disabled = activeIndex <= 0
        nextBtn.disabled = activeIndex >= activeItems.length - 1
        prevBtn.classList.toggle('opacity-40', prevBtn.disabled)
        nextBtn.classList.toggle('opacity-40', nextBtn.disabled)
    }

    modal.classList.remove('hidden')

    if (isInlineSafeImage(item.contentType, item.filename)) {
        openLink.href = item.inlineUrl
        openLink.classList.remove('hidden')
        bodyEl.innerHTML = `<div class="m-auto flex items-center justify-center w-full">
            <img data-lb-img src="${escHtml(item.inlineUrl)}" alt="${escHtml(item.title)}"
                class="max-h-[78dvh] max-w-full rounded-[12px] object-contain shadow-xs bg-white">
        </div>`
        bodyEl.querySelector<HTMLImageElement>('[data-lb-img]')!.addEventListener('error', () => {
            if (token === renderToken) renderUnsupported(bodyEl, item, 'Your browser could not display this image inline.')
        })
        return
    }

    if (isPdf(item.contentType, item.filename)) {
        openLink.href = item.inlineUrl
        openLink.classList.remove('hidden')
        bodyEl.innerHTML = `
            <iframe src="${escHtml(item.inlineUrl)}" title="${escHtml(item.title)}"
                class="w-full h-[76dvh] rounded-[12px] border border-g-border bg-white"></iframe>
            <p class="text-[11px] text-g-gray text-center mt-2">
                On mobile browsers, tap <a href="${escHtml(item.inlineUrl)}" target="_blank" rel="noopener noreferrer" class="text-g-blue hover:underline">Open ↗</a> for full multi-page PDF viewing.
            </p>`
        return
    }

    if (isVideo(item.contentType, item.filename)) {
        openLink.href = item.inlineUrl
        openLink.classList.remove('hidden')
        bodyEl.innerHTML = `<div class="m-auto flex items-center justify-center w-full">
            <video data-lb-vid controls playsinline src="${escHtml(item.inlineUrl)}"
                class="max-h-[78dvh] max-w-full rounded-[12px] bg-black shadow-xs"></video>
        </div>`
        bodyEl.querySelector<HTMLVideoElement>('[data-lb-vid]')!.addEventListener('error', () => {
            if (token === renderToken) renderUnsupported(bodyEl, item, 'Your browser could not play this video format inline.')
        })
        return
    }

    if (isAudio(item.contentType, item.filename)) {
        openLink.href = item.inlineUrl
        openLink.classList.remove('hidden')
        bodyEl.innerHTML = `
            <div class="m-auto w-full max-w-md bg-white border border-g-border rounded-[16px] p-6 text-center shadow-xs">
                <p class="text-sm font-semibold text-g-black break-words mb-4">${escHtml(item.title)}</p>
                <audio controls autoplay src="${escHtml(item.inlineUrl)}" class="w-full"></audio>
            </div>`
        return
    }

    if (isMarkdown(item.contentType, item.filename)) {
        if ((item.size ?? 0) > MAX_TEXT_PREVIEW_BYTES) {
            renderUnsupported(bodyEl, item, 'This file is too large to preview inline.')
            return
        }
        bodyEl.innerHTML = '<p class="text-xs text-g-gray m-auto">Loading preview…</p>'
        const text = await fetch(item.inlineUrl).then((r) => r.text())
        if (token !== renderToken) return
        const html = marked.parse(text, { breaks: true, gfm: true })
        bodyEl.innerHTML = `<div class="markdown-body bg-white border border-g-border rounded-[12px] p-5">${typeof html === 'string' ? html : ''}</div>`
        return
    }

    if (isTextPreviewable(item.contentType, item.filename)) {
        if ((item.size ?? 0) > MAX_TEXT_PREVIEW_BYTES) {
            renderUnsupported(bodyEl, item, 'This file is too large to preview inline.')
            return
        }
        bodyEl.innerHTML = '<p class="text-xs text-g-gray m-auto">Loading file…</p>'
        const text = await fetch(item.inlineUrl).then((r) => r.text())
        if (token !== renderToken) return
        bodyEl.innerHTML = `<pre class="text-xs font-mono text-g-black bg-white border border-g-border rounded-[12px] p-4 overflow-x-auto whitespace-pre-wrap break-words">${escHtml(text)}</pre>`
        return
    }

    renderUnsupported(bodyEl, item)
}

export function openLightbox(items: LightboxItem[], startIndex = 0): void {
    if (!items.length) return
    activeItems = items
    activeIndex = Math.max(0, Math.min(startIndex, items.length - 1))
    void renderCurrentItem()
}
