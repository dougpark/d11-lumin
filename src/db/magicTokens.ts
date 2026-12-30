// src/db/magicTokens.ts — Single-use magic link + 6-digit PIN tokens and D1 rate limits

import { hashToken } from '../utils/auth.ts'

const MAGIC_LINK_MINUTES = 15
const MAX_CODE_ATTEMPTS = 5

export type PendingRegistration = {
    slugPrefix?: string | null
    fullName?: string | null
    inviteCode?: string | null
}

type MagicTokenRow = {
    id: number
    email: string
    token: string
    code_hash: string
    code_attempts: number
    pending_slug_prefix: string | null
    pending_full_name: string | null
    pending_invite_code: string | null
    expires_at: number
    created_at: number
}

export function normalizeEmail(email: string): string {
    return email.trim().toLowerCase()
}

export function isValidEmail(email: string): boolean {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254
}

export function createMagicToken(): string {
    return crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '')
}

export function createSixDigitCode(): string {
    const bytes = crypto.getRandomValues(new Uint32Array(1))
    return (bytes[0]! % 1_000_000).toString().padStart(6, '0')
}

export async function createMagicLinkToken(
    db: D1Database,
    email: string,
    pending?: PendingRegistration,
    lifetimeMinutes = MAGIC_LINK_MINUTES,
): Promise<{ rawToken: string; rawCode: string }> {
    // Only one live token/code pair per email — consuming either invalidates both.
    await db.prepare('DELETE FROM magic_tokens WHERE email = ?').bind(email).run()

    const rawToken = createMagicToken()
    const rawCode = createSixDigitCode()
    const now = Date.now()
    const expiresAt = now + lifetimeMinutes * 60_000

    await db
        .prepare(
            `INSERT INTO magic_tokens
         (email, token, code_hash, code_attempts, pending_slug_prefix, pending_full_name, pending_invite_code, expires_at, created_at)
       VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?)`,
        )
        .bind(
            email,
            await hashToken(rawToken),
            await hashToken(rawCode),
            pending?.slugPrefix ?? null,
            pending?.fullName ?? null,
            pending?.inviteCode ?? null,
            expiresAt,
            now,
        )
        .run()

    return { rawToken, rawCode }
}

/**
 * Atomically consumes a magic-link token on POST /api/auth/verify.
 */
export async function verifyMagicTokenAndConsume(
    db: D1Database,
    rawToken: string,
): Promise<{ ok: true; email: string; pending: PendingRegistration } | { ok: false; error: string }> {
    const tokenHash = await hashToken(rawToken)
    const row = await db
        .prepare('SELECT * FROM magic_tokens WHERE token = ? LIMIT 1')
        .bind(tokenHash)
        .first<MagicTokenRow>()

    if (!row || row.expires_at <= Date.now()) {
        return { ok: false, error: 'This sign-in link is invalid or has expired.' }
    }

    const consumed = await db
        .prepare('DELETE FROM magic_tokens WHERE id = ? RETURNING id')
        .bind(row.id)
        .first<{ id: number }>()
    if (!consumed) {
        return { ok: false, error: 'This sign-in link is invalid or has expired.' }
    }

    return {
        ok: true,
        email: row.email,
        pending: {
            slugPrefix: row.pending_slug_prefix,
            fullName: row.pending_full_name,
            inviteCode: row.pending_invite_code,
        },
    }
}

/**
 * Validates a 6-digit PIN with an atomic attempt cap and consumes the token row on success.
 */
export async function verifyCodeAndConsume(
    db: D1Database,
    email: string,
    code: string,
): Promise<{ ok: true; pending: PendingRegistration } | { ok: false; error: string }> {
    const row = await db
        .prepare('SELECT * FROM magic_tokens WHERE email = ? LIMIT 1')
        .bind(email)
        .first<MagicTokenRow>()

    if (!row || row.expires_at <= Date.now() || !row.code_hash) {
        return { ok: false, error: 'This code is invalid or has expired. Please request a new one.' }
    }

    const claimed = await db
        .prepare('UPDATE magic_tokens SET code_attempts = code_attempts + 1 WHERE id = ? AND code_attempts < ? RETURNING id')
        .bind(row.id, MAX_CODE_ATTEMPTS)
        .first<{ id: number }>()
    if (!claimed) {
        await db.prepare('DELETE FROM magic_tokens WHERE id = ?').bind(row.id).run()
        return { ok: false, error: 'Too many incorrect attempts. Please request a new code.' }
    }

    const codeHash = await hashToken(code)
    if (codeHash !== row.code_hash) {
        return { ok: false, error: 'That code is incorrect. Please try again.' }
    }

    const consumed = await db
        .prepare('DELETE FROM magic_tokens WHERE id = ? RETURNING id')
        .bind(row.id)
        .first<{ id: number }>()
    if (!consumed) {
        return { ok: false, error: 'This code is invalid or has expired. Please request a new one.' }
    }

    return {
        ok: true,
        pending: {
            slugPrefix: row.pending_slug_prefix,
            fullName: row.pending_full_name,
            inviteCode: row.pending_invite_code,
        },
    }
}

/**
 * Per-email rate limit: 1 email per 60 seconds, max 10 emails per 24 hours.
 */
export async function checkEmailRateLimit(
    db: D1Database,
    email: string,
): Promise<{ allowed: true; dailyCount: number; dailyStartedAt: number } | { allowed: false; error: string }> {
    const now = Date.now()
    const row = await db
        .prepare('SELECT * FROM magic_link_rate_limits WHERE email = ? LIMIT 1')
        .bind(email)
        .first<{ email: string; minute_started_at: number; daily_started_at: number; daily_count: number }>()

    const minuteElapsed = row ? now - row.minute_started_at : Number.POSITIVE_INFINITY
    const sameDay = row ? now - row.daily_started_at < 24 * 60 * 60_000 : false

    if (minuteElapsed < 60_000) {
        return { allowed: false, error: 'Please wait one minute before requesting another link.' }
    }
    if (sameDay && row && row.daily_count >= 10) {
        return { allowed: false, error: 'Daily sign-in link limit reached. Please try again tomorrow.' }
    }

    return {
        allowed: true,
        dailyCount: sameDay && row ? row.daily_count + 1 : 1,
        dailyStartedAt: sameDay && row ? row.daily_started_at : now,
    }
}

export async function recordEmailRateLimit(
    db: D1Database,
    email: string,
    dailyStartedAt: number,
    dailyCount: number,
): Promise<void> {
    const now = Date.now()
    await db
        .prepare(
            `INSERT INTO magic_link_rate_limits (email, minute_started_at, daily_started_at, daily_count)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(email) DO UPDATE SET
         minute_started_at = excluded.minute_started_at,
         daily_started_at = excluded.daily_started_at,
         daily_count = excluded.daily_count`,
        )
        .bind(email, now, dailyStartedAt, dailyCount)
        .run()
}

/**
 * D1-backed IP rate limit (persists across edge isolates).
 */
export async function checkIpRateLimit(
    db: D1Database,
    key: string,
    opts: { max: number; windowMs: number },
): Promise<{ allowed: true } | { allowed: false; retryAfterSeconds: number }> {
    const now = Date.now()
    const row = await db
        .prepare('SELECT window_started_at, count FROM rate_limits WHERE key = ? LIMIT 1')
        .bind(key)
        .first<{ window_started_at: number; count: number }>()

    const withinWindow = row ? now - row.window_started_at < opts.windowMs : false
    if (withinWindow && row && row.count >= opts.max) {
        const retryAfterSeconds = Math.max(1, Math.ceil((row.window_started_at + opts.windowMs - now) / 1000))
        return { allowed: false, retryAfterSeconds }
    }

    const nextWindowStart = withinWindow && row ? row.window_started_at : now
    const nextCount = withinWindow && row ? row.count + 1 : 1

    await db
        .prepare(
            `INSERT INTO rate_limits (key, window_started_at, count)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         window_started_at = excluded.window_started_at,
         count = excluded.count`,
        )
        .bind(key, nextWindowStart, nextCount)
        .run()

    return { allowed: true }
}
