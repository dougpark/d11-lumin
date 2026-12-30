import './styles.css'

const params = new URLSearchParams(location.search)
const token = params.get('token')?.trim() || ''
const rawNext = params.get('next') || ''
const nextPath = rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : '/'

const loadingEl = document.querySelector<HTMLDivElement>('#state-loading')!
const errorEl = document.querySelector<HTMLDivElement>('#state-error')!
const errorMsgEl = document.querySelector<HTMLParagraphElement>('#error-message')!

function showError(msg: string) {
    loadingEl.classList.add('hidden')
    errorMsgEl.textContent = msg
    errorEl.classList.remove('hidden')
}

async function verify() {
    if (!token) {
        showError('This sign-in link is missing its token. Please request a new link.')
        return
    }

    try {
        const res = await fetch('/api/auth/verify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token }),
        })
        const data = (await res.json().catch(() => ({}))) as { error?: string }
        if (!res.ok) {
            showError(data.error || 'This sign-in link is invalid or has expired. Please request a new one.')
            return
        }
        location.replace(nextPath)
    } catch {
        showError('Network error while verifying your sign-in link. Please try again.')
    }
}

void verify()
