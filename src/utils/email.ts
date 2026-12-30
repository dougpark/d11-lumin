// src/utils/email.ts — Cloudflare Email Sending helper for magic-link + 6-digit PIN auth

export type EmailBinding = {
    send(message: {
        to: string
        from: string
        subject: string
        html: string
        text: string
        replyTo?: string
    }): Promise<unknown>
}

export type MailContext = {
    binding: EmailBinding
    from: string
    siteName: string
    origin: string
}

// Inline theme matching Lumin's Gemini-Modern palette (email clients ignore <style>).
const emailTheme = {
    page: '#f8fafc',
    card: '#ffffff',
    border: '#e3e3e3',
    text: '#1f1f1f',
    muted: '#474747',
    button: '#4285f4',
    buttonText: '#ffffff',
}

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

function button(href: string, label: string): string {
    const t = emailTheme
    return `<p style="text-align:center;margin:24px 0"><a href="${href}" style="display:inline-block;background:${t.button};color:${t.buttonText};padding:12px 24px;border-radius:999px;text-decoration:none;font-weight:600">${escapeHtml(label)}</a></p>`
}

function layout(title: string, bodyHtml: string): string {
    const t = emailTheme
    return `<div style="background:${t.page};padding:32px 16px;font-family:Arial,sans-serif"><div style="max-width:520px;margin:0 auto;background:${t.card};border:1px solid ${t.border};border-radius:20px;padding:32px;color:${t.text}"><h1 style="font-size:22px;text-align:center;margin:0 0 16px">${title}</h1>${bodyHtml}</div></div>`
}

function fromHeader(ctx: MailContext): string {
    return `"${ctx.siteName.replace(/"/g, '')}" <${ctx.from}>`
}

export async function sendMagicLinkEmail(
    ctx: MailContext,
    toEmail: string,
    token: string,
    code: string,
    nextPath?: string | null,
): Promise<void> {
    const nextQuery = nextPath && nextPath.startsWith('/') ? `&next=${encodeURIComponent(nextPath)}` : ''
    const loginUrl = `${ctx.origin}/auth/verify?token=${encodeURIComponent(token)}${nextQuery}`
    const t = emailTheme

    const html = layout(
        escapeHtml(ctx.siteName),
        [
            '<p>Use the button below to sign in.</p>',
            button(loginUrl, 'Sign in to Lumin'),
            `<p style="color:${t.muted};font-size:14px">Or enter this 6-digit code on the sign-in screen:</p>`,
            `<p style="font-size:32px;font-weight:700;letter-spacing:4px;margin:8px 0;text-align:center">${escapeHtml(code)}</p>`,
            `<p style="color:${t.muted};font-size:13px;margin-top:24px">This link and code expire in 15 minutes and can only be used once. If you did not request it, you can ignore this email.</p>`,
        ].join(''),
    )
    const text = `${ctx.siteName}\n\nSign in using this link:\n${loginUrl}\n\nOr enter this 6-digit code on the sign-in screen:\n${code}\n\nThis link and code expire in 15 minutes and can only be used once.`

    await ctx.binding.send({
        to: toEmail,
        from: fromHeader(ctx),
        subject: `Your ${ctx.siteName} sign-in link`,
        html,
        text,
    })
}

export function logEmailFailure(label: string, error: unknown, recipient?: string): void {
    const emailError = error as { code?: string; message?: string }
    console.error(label, {
        code: emailError?.code ?? 'UNKNOWN',
        message: emailError?.message ?? 'Unknown email provider error',
        ...(recipient ? { recipientDomain: recipient.split('@')[1] ?? 'unknown' } : {}),
    })
}
