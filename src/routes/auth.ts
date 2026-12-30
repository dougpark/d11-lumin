// src/routes/auth.ts — Email magic-link + 6-digit PIN auth with 30-day rolling HttpOnly sessions

import { Hono } from 'hono'
import type { Context } from 'hono'
import { getCookie } from 'hono/cookie'
import type { Env, Variables } from '../index.ts'
import { hashToken, generateToken } from '../utils/auth.ts'
import { authMiddleware } from '../middleware/authMiddleware.ts'
import { getUserByEmail, getUserBySlugPrefix, createUser } from '../db/users.ts'
import {
    createSession,
    deleteSession,
    deleteAllUserSessions,
    expiredSessionCookie,
    sessionCookie,
    SESSION_COOKIE,
} from '../db/sessions.ts'
import {
    checkEmailRateLimit,
    checkIpRateLimit,
    createMagicLinkToken,
    isValidEmail,
    normalizeEmail,
    recordEmailRateLimit,
    verifyCodeAndConsume,
    verifyMagicTokenAndConsume,
    type PendingRegistration,
} from '../db/magicTokens.ts'
import {
    getInviteByCode,
    checkInviteValidity,
    redeemInviteCode,
    releaseInviteCode,
    recordInviteRedemption,
} from '../db/invites.ts'
import { logEmailFailure, sendMagicLinkEmail } from '../utils/email.ts'

const auth = new Hono<{ Bindings: Env; Variables: Variables }>()

const SENT_MESSAGE = 'A sign-in link and 6-digit code are on their way.'

function clientIp(c: { req: { header: (name: string) => string | undefined } }): string {
    return c.req.header('CF-Connecting-IP') || 'unknown'
}

function deviceFrom(c: { req: { header: (name: string) => string | undefined } }) {
    return {
        userAgent: c.req.header('User-Agent') ?? null,
        ipAddress: c.req.header('CF-Connecting-IP') ?? null,
    }
}

async function completeAuthResponse(
    c: Context<{ Bindings: Env; Variables: Variables }>,
    rawEmail: string,
    pending?: PendingRegistration,
) {
    const email = normalizeEmail(rawEmail)
    let user = await getUserByEmail(c.env.DB, email)

    // Complete invite-gated (or bootstrap) registration if this verification is for a new account.
    if (!user && pending?.slugPrefix) {
        const userCountRow = await c.env.DB.prepare('SELECT COUNT(*) AS cnt FROM users').first<{ cnt: number }>()
        const isBootstrap = (userCountRow?.cnt ?? 0) === 0

        let claimed: Awaited<ReturnType<typeof redeemInviteCode>> = null
        if (!isBootstrap) {
            if (!pending.inviteCode) {
                return c.json({ error: 'An invite code is required to register. Contact an admin for an invite link.' }, 400)
            }
            claimed = await redeemInviteCode(c.env.DB, pending.inviteCode)
            if (!claimed) {
                return c.json({ error: 'This invite link is invalid, expired, revoked, or has already been used.' }, 400)
            }
        }

        const unusedTokenHash = await hashToken(generateToken())
        try {
            user = await createUser(c.env.DB, {
                token_hash: unusedTokenHash,
                slug_prefix: pending.slugPrefix,
                full_name: pending.fullName || undefined,
                email,
            })
            if (claimed) {
                c.executionCtx.waitUntil(recordInviteRedemption(c.env.DB, claimed.id, user.id))
            }
        } catch {
            if (claimed) {
                c.executionCtx.waitUntil(releaseInviteCode(c.env.DB, claimed.id))
            }
            return c.json({ error: 'Handle or email is already taken.' }, 409)
        }
    }

    if (!user) {
        return c.json({ error: 'No account is associated with this email. Ask an admin for an invite link.' }, 403)
    }

    const { rawSession, expiresAt } = await createSession(c.env.DB, user.id, deviceFrom(c))
    const secure = new URL(c.req.url).protocol === 'https:'

    const response = c.json({
        ok: true,
        user: {
            id: user.id,
            slug_prefix: user.slug_prefix,
            full_name: user.full_name,
            email: user.email,
            is_admin: user.is_admin,
        },
    })
    response.headers.append('Set-Cookie', sessionCookie(rawSession, expiresAt, secure))
    // Clear any leftover legacy d11_auth cookie on login
    response.headers.append('Set-Cookie', `d11_auth=; Path=/; Max-Age=0; SameSite=Lax${secure ? '; Secure' : ''}`)
    return response
}

/**
 * GET /api/auth/bootstrap-status
 * Tells the registration UI whether this is a fresh install with zero users.
 */
auth.get('/bootstrap-status', async (c) => {
    const row = await c.env.DB.prepare('SELECT COUNT(*) AS cnt FROM users').first<{ cnt: number }>()
    return c.json({ bootstrap_available: (row?.cnt ?? 0) === 0 })
})

/**
 * GET /api/auth/invite/:code
 * Pre-flight invite validation for the registration UI (does not consume a use).
 */
auth.get('/invite/:code', async (c) => {
    const ipLimit = await checkIpRateLimit(c.env.DB, `invite_ip:${clientIp(c)}`, { max: 15, windowMs: 60_000 })
    if (!ipLimit.allowed) {
        c.header('Retry-After', String(ipLimit.retryAfterSeconds))
        return c.json({ valid: false, reason: 'rate_limited' }, 429)
    }

    const code = c.req.param('code')
    if (!code) return c.json({ valid: false, reason: 'not_found' }, 400)

    const invite = await getInviteByCode(c.env.DB, code)
    const now = new Date().toISOString()
    return c.json(checkInviteValidity(invite, now))
})

/**
 * POST /api/auth/request-link
 * Body: { email, mode?: 'login' | 'register', slug_prefix?, full_name?, invite?, next?, website? }
 *
 * Sends a single-use magic link + 6-digit PIN from lumin@d11.me.
 */
auth.post('/request-link', async (c) => {
    const body = await c.req
        .json<{
            email?: string
            mode?: 'login' | 'register'
            slug_prefix?: string
            full_name?: string
            invite?: string
            next?: string
            website?: string
        }>()
        .catch(() => ({} as Record<string, undefined>))

    // Silent honeypot
    if (body.website?.trim()) return c.json({ message: SENT_MESSAGE })

    const ipLimit = await checkIpRateLimit(c.env.DB, `auth_ip:${clientIp(c)}`, { max: 10, windowMs: 15 * 60_000 })
    if (!ipLimit.allowed) {
        c.header('Retry-After', String(ipLimit.retryAfterSeconds))
        return c.json({ error: 'Too many sign-in attempts from this network. Please wait a few minutes and try again.' }, 429)
    }

    const email = normalizeEmail(body.email ?? '')
    if (!isValidEmail(email)) return c.json({ error: 'Enter a valid email address.' }, 400)

    const isRegister = body.mode === 'register'
    let pending: PendingRegistration | undefined

    if (isRegister) {
        const slugPrefix = (body.slug_prefix ?? '').trim().toLowerCase()
        const fullName = (body.full_name ?? '').trim().slice(0, 100) || null
        const inviteCode = (body.invite ?? '').trim() || null

        if (!slugPrefix || !/^[a-z0-9_-]{2,32}$/.test(slugPrefix)) {
            return c.json({ error: 'Handle must be 2–32 lowercase letters, numbers, dashes, or underscores.' }, 400)
        }

        const existingByEmail = await getUserByEmail(c.env.DB, email)
        if (existingByEmail) {
            return c.json({ error: 'An account with that email already exists. Try signing in instead.' }, 409)
        }
        const existingByPrefix = await getUserBySlugPrefix(c.env.DB, slugPrefix)
        if (existingByPrefix) {
            return c.json({ error: 'That handle is already taken. Choose another one.' }, 409)
        }

        const userCountRow = await c.env.DB.prepare('SELECT COUNT(*) AS cnt FROM users').first<{ cnt: number }>()
        const isBootstrap = (userCountRow?.cnt ?? 0) === 0
        if (!isBootstrap) {
            if (!inviteCode) {
                return c.json({ error: 'An invite code is required to register. Ask an admin for an invite link.' }, 400)
            }
            const invite = await getInviteByCode(c.env.DB, inviteCode)
            const validity = checkInviteValidity(invite, new Date().toISOString())
            if (!validity.valid) {
                return c.json({ error: 'This invite link is invalid, expired, revoked, or has already been used.' }, 400)
            }
        }

        pending = { slugPrefix, fullName, inviteCode }
    } else {
        // Don't reveal whether an email exists — silently no-op for unknown emails.
        const existing = await getUserByEmail(c.env.DB, email)
        if (!existing) {
            return c.json({ message: SENT_MESSAGE })
        }
    }

    const emailLimit = await checkEmailRateLimit(c.env.DB, email)
    if (!emailLimit.allowed) {
        return c.json({ error: emailLimit.error }, 429)
    }

    await recordEmailRateLimit(c.env.DB, email, emailLimit.dailyStartedAt, emailLimit.dailyCount)

    const { rawToken, rawCode } = await createMagicLinkToken(c.env.DB, email, pending)
    const origin = new URL(c.req.url).origin
    const mailFrom = c.env.MAIL_FROM || 'lumin@d11.me'

    try {
        await sendMagicLinkEmail(
            {
                binding: c.env.EMAIL,
                from: mailFrom,
                siteName: 'Lumin',
                origin,
            },
            email,
            rawToken,
            rawCode,
            body.next,
        )
    } catch (error) {
        logEmailFailure('Magic-link email failed', error, email)
        return c.json({ error: 'We could not send the email right now. Please try again later.' }, 503)
    }

    return c.json({ message: SENT_MESSAGE })
})

/**
 * POST /api/auth/verify
 * POST-only so email link scanners that prefetch GET URLs cannot consume the single-use token.
 */
auth.post('/verify', async (c) => {
    const body = await c.req.json<{ token?: string }>().catch(() => ({ token: undefined }))
    const rawToken = body.token?.trim()
    if (!rawToken) return c.json({ error: 'Missing sign-in token.' }, 400)

    const result = await verifyMagicTokenAndConsume(c.env.DB, rawToken)
    if (!result.ok) return c.json({ error: result.error }, 400)

    return completeAuthResponse(c, result.email, result.pending)
})

/**
 * POST /api/auth/verify-code
 * Verifies the 6-digit PIN from the email and issues a 30-day rolling session cookie.
 */
auth.post('/verify-code', async (c) => {
    const body = await c.req.json<{ email?: string; code?: string }>().catch(() => ({ email: undefined, code: undefined }))
    const email = normalizeEmail(body.email ?? '')
    const code = (body.code ?? '').trim()

    if (!isValidEmail(email)) return c.json({ error: 'Enter a valid email address.' }, 400)
    if (!/^\d{6}$/.test(code)) return c.json({ error: 'Enter the 6-digit code from your email.' }, 400)

    const result = await verifyCodeAndConsume(c.env.DB, email, code)
    if (!result.ok) return c.json({ error: result.error }, 400)

    return completeAuthResponse(c, email, result.pending)
})

/**
 * GET /api/auth/me
 * Returns the authenticated user's profile (session cookie via authMiddleware).
 */
auth.get('/me', authMiddleware, async (c) => {
    const user = c.get('user')
    return c.json({
        id: user.id,
        slug_prefix: user.slug_prefix,
        full_name: user.full_name,
        email: user.email,
        phone: user.phone,
        created_at: user.created_at,
        is_admin: user.is_admin,
    })
})

/**
 * POST /api/auth/logout
 * Deletes the current session and clears the HttpOnly cookie.
 */
auth.post('/logout', async (c) => {
    const rawSession = getCookie(c, SESSION_COOKIE)
    if (rawSession) {
        await deleteSession(c.env.DB, rawSession)
    }
    const secure = new URL(c.req.url).protocol === 'https:'
    const response = c.json({ ok: true })
    response.headers.append('Set-Cookie', expiredSessionCookie(secure))
    response.headers.append('Set-Cookie', `d11_auth=; Path=/; Max-Age=0; SameSite=Lax${secure ? '; Secure' : ''}`)
    response.headers.set('Clear-Site-Data', '"cache", "storage"')
    return response
})

/**
 * POST /api/auth/logout-all
 * Signs out every active browser/device for the authenticated user.
 */
auth.post('/logout-all', authMiddleware, async (c) => {
    const user = c.get('user')
    await deleteAllUserSessions(c.env.DB, user.id)
    const secure = new URL(c.req.url).protocol === 'https:'
    const response = c.json({ ok: true })
    response.headers.append('Set-Cookie', expiredSessionCookie(secure))
    response.headers.append('Set-Cookie', `d11_auth=; Path=/; Max-Age=0; SameSite=Lax${secure ? '; Secure' : ''}`)
    response.headers.set('Clear-Site-Data', '"cache", "storage"')
    return response
})

export default auth
