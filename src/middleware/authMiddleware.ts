// src/middleware/authMiddleware.ts
// Hono middleware: validates 30-day rolling HttpOnly session cookie, attaches user to context

import type { Context, Next } from 'hono'
import { getCookie } from 'hono/cookie'
import { findUserBySession, SESSION_COOKIE, sessionCookie } from '../db/sessions.ts'
import type { User } from '../db/types.ts'
import type { Env, Variables } from '../index.ts'

/**
 * Optionally resolves the signed-in user from the HttpOnly session cookie.
 * If the session is within the rolling renewal window (< 15 days left),
 * appends a refreshed Set-Cookie header to the response.
 */
export async function resolveOptionalSession(
    c: Context<{ Bindings: Env; Variables: Variables }>,
): Promise<User | null> {
    const rawSession = getCookie(c, SESSION_COOKIE)
    if (!rawSession) return null

    const result = await findUserBySession(c.env.DB, rawSession)
    if (!result) return null

    if (result.renewedExpiresAt) {
        const secure = new URL(c.req.url).protocol === 'https:'
        c.header('Set-Cookie', sessionCookie(rawSession, result.renewedExpiresAt, secure), { append: true })
    }

    return result.user
}

export async function authMiddleware(c: Context<{ Bindings: Env; Variables: Variables }>, next: Next) {
    const rawSession = getCookie(c, SESSION_COOKIE)
    if (!rawSession) {
        return c.json({ error: 'Unauthorized' }, 401)
    }

    const result = await findUserBySession(c.env.DB, rawSession)
    if (!result) {
        return c.json({ error: 'Unauthorized' }, 401)
    }

    c.set('user', result.user)
    await next()

    if (result.renewedExpiresAt) {
        const secure = new URL(c.req.url).protocol === 'https:'
        c.header('Set-Cookie', sessionCookie(rawSession, result.renewedExpiresAt, secure), { append: true })
    }
}
