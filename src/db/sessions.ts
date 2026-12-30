// src/db/sessions.ts — 30-day rolling HttpOnly session management (ported from fwtech_forum)

import { hashToken } from '../utils/auth.ts'
import type { User } from './types.ts'

export const SESSION_COOKIE = 'lumin_session'
export const SESSION_DAYS = 30
export const SESSION_RENEW_THRESHOLD_DAYS = 15
const LAST_SEEN_THROTTLE_MS = 15 * 60_000

type SessionRow = {
    id: string
    user_id: number
    expires_at: number
    user_agent: string | null
    ip_address: string | null
    last_seen_at: number | null
    created_at: number
}

export async function createSession(
    db: D1Database,
    userId: number,
    device?: { userAgent?: string | null; ipAddress?: string | null },
): Promise<{ rawSession: string; expiresAt: Date }> {
    const rawSession = crypto.randomUUID() + crypto.randomUUID().replaceAll('-', '')
    const now = Date.now()
    const expiresAtMs = now + SESSION_DAYS * 24 * 60 * 60_000
    const sessionId = await hashToken(rawSession)

    await db
        .prepare(
            `INSERT INTO sessions (id, user_id, expires_at, user_agent, ip_address, last_seen_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
            sessionId,
            userId,
            expiresAtMs,
            device?.userAgent ?? null,
            device?.ipAddress ?? null,
            now,
            now,
        )
        .run()

    return { rawSession, expiresAt: new Date(expiresAtMs) }
}

export async function findUserBySession(
    db: D1Database,
    rawSession: string,
): Promise<{ user: User; previousLastSeenAt: number | null; renewedExpiresAt?: Date } | null> {
    const sessionId = await hashToken(rawSession)
    const session = await db
        .prepare('SELECT * FROM sessions WHERE id = ? LIMIT 1')
        .bind(sessionId)
        .first<SessionRow>()

    const now = Date.now()
    if (!session || session.expires_at <= now) return null

    const user = await db
        .prepare('SELECT * FROM users WHERE id = ? LIMIT 1')
        .bind(session.user_id)
        .first<User>()
    if (!user) return null

    const previousLastSeenAt = session.last_seen_at ?? null
    const remainingMs = session.expires_at - now
    const thresholdMs = SESSION_RENEW_THRESHOLD_DAYS * 24 * 60 * 60_000
    const needsLastSeenUpdate = !session.last_seen_at || now - session.last_seen_at > LAST_SEEN_THROTTLE_MS

    if (remainingMs < thresholdMs) {
        const renewedExpiresAtMs = now + SESSION_DAYS * 24 * 60 * 60_000
        if (needsLastSeenUpdate) {
            await db
                .prepare('UPDATE sessions SET expires_at = ?, last_seen_at = ? WHERE id = ?')
                .bind(renewedExpiresAtMs, now, sessionId)
                .run()
        } else {
            await db
                .prepare('UPDATE sessions SET expires_at = ? WHERE id = ?')
                .bind(renewedExpiresAtMs, sessionId)
                .run()
        }
        return { user, previousLastSeenAt, renewedExpiresAt: new Date(renewedExpiresAtMs) }
    }

    if (needsLastSeenUpdate) {
        await db
            .prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?')
            .bind(now, sessionId)
            .run()
    }

    return { user, previousLastSeenAt }
}

export async function deleteSession(db: D1Database, rawSession: string): Promise<void> {
    const sessionId = await hashToken(rawSession)
    await db.prepare('DELETE FROM sessions WHERE id = ?').bind(sessionId).run()
}

export async function deleteAllUserSessions(db: D1Database, userId: number): Promise<void> {
    await db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId).run()
}

export function sessionCookie(value: string, expiresAt: Date, secure: boolean): string {
    const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000))
    return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`
}

export function expiredSessionCookie(secure: boolean): string {
    return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`
}
