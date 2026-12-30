import './styles.css'

const params = new URLSearchParams(location.search)
const rawNext = params.get('next') || ''
const nextPath = rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : '/'
const inviteCode = params.get('invite') || ''
const initialMode =
    params.get('mode') === 'register' || params.get('auth') === 'register' || inviteCode
        ? 'register'
        : 'login'

const qs = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!

const stepRequest = qs<HTMLDivElement>('#step-request')
const stepCode = qs<HTMLDivElement>('#step-code')
const tabLogin = qs<HTMLButtonElement>('#tab-login')
const tabRegister = qs<HTMLButtonElement>('#tab-register')
const loginForm = qs<HTMLFormElement>('#login-form')
const registerPanel = qs<HTMLDivElement>('#register-panel')
const registerForm = qs<HTMLFormElement>('#register-form')
const inviteBlocked = qs<HTMLDivElement>('#invite-blocked')
const inviteBlockedMsg = qs<HTMLParagraphElement>('#invite-blocked-message')

const loginEmail = qs<HTMLInputElement>('#login-email')
const loginWebsite = qs<HTMLInputElement>('#login-website')
const loginError = qs<HTMLParagraphElement>('#login-error')
const loginSubmit = qs<HTMLButtonElement>('#login-submit')

const regEmail = qs<HTMLInputElement>('#reg-email')
const regPrefix = qs<HTMLInputElement>('#reg-prefix')
const regName = qs<HTMLInputElement>('#reg-name')
const regWebsite = qs<HTMLInputElement>('#reg-website')
const regError = qs<HTMLParagraphElement>('#reg-error')
const regSubmit = qs<HTMLButtonElement>('#reg-submit')

const sentEmailEl = qs<HTMLElement>('#sent-email')
const codeForm = qs<HTMLFormElement>('#code-form')
const pinInput = qs<HTMLInputElement>('#pin-code')
const codeError = qs<HTMLParagraphElement>('#code-error')
const codeSubmit = qs<HTMLButtonElement>('#code-submit')
const btnBack = qs<HTMLButtonElement>('#btn-back')
const btnResend = qs<HTMLButtonElement>('#btn-resend')

let activeEmail = ''
let lastRequestPayload: Record<string, unknown> | null = null
let registerChecked = false

function showError(el: HTMLParagraphElement, msg: string) {
    el.textContent = msg
    el.classList.remove('hidden')
}

function clearError(el: HTMLParagraphElement) {
    el.textContent = ''
    el.classList.add('hidden')
}

function switchTab(mode: 'login' | 'register') {
    const isReg = mode === 'register'
    tabLogin.className = isReg
        ? 'flex-1 py-2 text-sm font-semibold rounded-full transition-colors text-g-gray hover:text-g-black'
        : 'flex-1 py-2 text-sm font-semibold rounded-full transition-colors bg-white text-g-black shadow-xs'
    tabRegister.className = isReg
        ? 'flex-1 py-2 text-sm font-semibold rounded-full transition-colors bg-white text-g-black shadow-xs'
        : 'flex-1 py-2 text-sm font-semibold rounded-full transition-colors text-g-gray hover:text-g-black'

    loginForm.classList.toggle('hidden', isReg)
    registerPanel.classList.toggle('hidden', !isReg)

    if (isReg && !registerChecked) {
        registerChecked = true
        void checkRegistrationEligibility()
    }
}

async function checkRegistrationEligibility() {
    try {
        const bootRes = await fetch('/api/auth/bootstrap-status')
        const bootData = (await bootRes.json().catch(() => ({}))) as { bootstrap_available?: boolean }
        if (bootData.bootstrap_available) {
            inviteBlocked.classList.add('hidden')
            registerForm.classList.remove('hidden')
            return
        }

        if (!inviteCode) {
            inviteBlockedMsg.textContent = 'This app is invite-only. Ask an admin for an invite link to create an account.'
            inviteBlocked.classList.remove('hidden')
            registerForm.classList.add('hidden')
            return
        }

        const invRes = await fetch(`/api/auth/invite/${encodeURIComponent(inviteCode)}`)
        const invData = (await invRes.json().catch(() => ({}))) as { valid?: boolean; reason?: string }
        if (!invData.valid) {
            inviteBlockedMsg.textContent =
                invData.reason === 'rate_limited'
                    ? 'Too many attempts. Please wait a minute and try again.'
                    : 'This invite link is invalid, expired, revoked, or has already been used. Contact an admin for a new invite.'
            inviteBlocked.classList.remove('hidden')
            registerForm.classList.add('hidden')
            return
        }

        inviteBlocked.classList.add('hidden')
        registerForm.classList.remove('hidden')
    } catch {
        inviteBlockedMsg.textContent = 'Could not verify invite status right now. Please refresh and try again.'
        inviteBlocked.classList.remove('hidden')
        registerForm.classList.add('hidden')
    }
}

function showCodeStep(email: string) {
    activeEmail = email
    sentEmailEl.textContent = email
    pinInput.value = ''
    clearError(codeError)
    stepRequest.classList.add('hidden')
    stepCode.classList.remove('hidden')
    pinInput.focus()
}

async function sendLinkRequest(payload: Record<string, unknown>, submitBtn: HTMLButtonElement, errEl: HTMLParagraphElement) {
    clearError(errEl)
    const origText = submitBtn.textContent || ''
    submitBtn.disabled = true
    submitBtn.textContent = 'Sending…'

    try {
        const res = await fetch('/api/auth/request-link', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
        })
        const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string }
        if (!res.ok) {
            showError(errEl, data.error || 'Could not send sign-in link.')
            return
        }
        lastRequestPayload = payload
        showCodeStep(String(payload.email || '').trim().toLowerCase())
    } catch {
        showError(errEl, 'Network error. Please try again.')
    } finally {
        submitBtn.disabled = false
        submitBtn.textContent = origText
    }
}

tabLogin.addEventListener('click', () => switchTab('login'))
tabRegister.addEventListener('click', () => switchTab('register'))

loginForm.addEventListener('submit', (e) => {
    e.preventDefault()
    const email = loginEmail.value.trim().toLowerCase()
    if (!email) return
    void sendLinkRequest(
        { email, mode: 'login', next: nextPath, website: loginWebsite.value },
        loginSubmit,
        loginError,
    )
})

registerForm.addEventListener('submit', (e) => {
    e.preventDefault()
    const email = regEmail.value.trim().toLowerCase()
    const slug_prefix = regPrefix.value.trim().toLowerCase()
    const full_name = regName.value.trim()
    if (!email || !slug_prefix) return
    void sendLinkRequest(
        {
            email,
            mode: 'register',
            slug_prefix,
            full_name: full_name || undefined,
            invite: inviteCode || undefined,
            next: nextPath,
            website: regWebsite.value,
        },
        regSubmit,
        regError,
    )
})

pinInput.addEventListener('input', () => {
    pinInput.value = pinInput.value.replace(/\D/g, '').slice(0, 6)
})

codeForm.addEventListener('submit', async (e) => {
    e.preventDefault()
    clearError(codeError)
    const code = pinInput.value.trim()
    if (!/^\d{6}$/.test(code)) {
        showError(codeError, 'Enter the 6-digit code from your email.')
        return
    }

    codeSubmit.disabled = true
    codeSubmit.textContent = 'Verifying…'
    try {
        const res = await fetch('/api/auth/verify-code', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: activeEmail, code }),
        })
        const data = (await res.json().catch(() => ({}))) as { error?: string }
        if (!res.ok) {
            showError(codeError, data.error || 'Could not verify code.')
            return
        }
        location.href = nextPath
    } catch {
        showError(codeError, 'Network error. Please try again.')
    } finally {
        codeSubmit.disabled = false
        codeSubmit.textContent = 'Verify & Sign In'
    }
})

btnBack.addEventListener('click', () => {
    stepCode.classList.add('hidden')
    stepRequest.classList.remove('hidden')
})

btnResend.addEventListener('click', async () => {
    if (!lastRequestPayload) return
    clearError(codeError)
    btnResend.disabled = true
    btnResend.textContent = 'Sending…'
    try {
        const res = await fetch('/api/auth/request-link', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(lastRequestPayload),
        })
        const data = (await res.json().catch(() => ({}))) as { error?: string }
        if (!res.ok) {
            showError(codeError, data.error || 'Could not resend code.')
        } else {
            btnResend.textContent = 'Sent!'
            setTimeout(() => { btnResend.textContent = 'Resend code' }, 3000)
        }
    } catch {
        showError(codeError, 'Network error. Please try again.')
    } finally {
        btnResend.disabled = false
    }
})

// Boot: redirect immediately if already authenticated
async function init() {
    switchTab(initialMode)
    try {
        const res = await fetch('/api/auth/me')
        if (res.ok) {
            location.href = nextPath
        }
    } catch {
        // stay on login page
    }
}

void init()
