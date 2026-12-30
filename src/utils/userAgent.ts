// src/utils/userAgent.ts — lightweight User-Agent and referrer parsing for click reports

export type DeviceType = 'Desktop' | 'Mobile' | 'Tablet' | 'Bot' | 'Unknown'

export type ParsedUserAgent = {
    browser: string
    os: string
    device: DeviceType
    is_bot: boolean
}

const BOT_RE =
    /bot|crawler|spider|slack|discord|twitter|facebook|whatsapp|telegram|preview|unfurl|curl|wget|python-requests|python-urllib|go-http-client|axios|node-fetch|undici|headless|lighthouse|bingpreview|embedly|quora link preview|redditbot|linkedinbot|applebot|pinterest|vkshare|w3c_validator/i

export function parseUserAgent(raw: string | null | undefined): ParsedUserAgent {
    const ua = (raw ?? '').trim()
    if (!ua) {
        return { browser: 'Unknown', os: 'Unknown', device: 'Unknown', is_bot: false }
    }

    const isBot = BOT_RE.test(ua)

    // Browser detection (order matters — Edge/Opera/Brave/Samsung include Chrome/Safari tokens)
    let browser = 'Other'
    if (isBot) {
        if (/slack/i.test(ua)) browser = 'Slack Preview'
        else if (/discord/i.test(ua)) browser = 'Discord Preview'
        else if (/twitter/i.test(ua)) browser = 'Twitter/X Preview'
        else if (/facebook|meta-external/i.test(ua)) browser = 'Facebook Preview'
        else if (/whatsapp/i.test(ua)) browser = 'WhatsApp Preview'
        else if (/telegram/i.test(ua)) browser = 'Telegram Preview'
        else if (/linkedin/i.test(ua)) browser = 'LinkedIn Preview'
        else if (/googlebot/i.test(ua)) browser = 'Googlebot'
        else if (/bingbot|bingpreview/i.test(ua)) browser = 'Bingbot'
        else if (/curl\//i.test(ua)) browser = 'curl'
        else if (/wget/i.test(ua)) browser = 'wget'
        else browser = 'Bot / Preview'
    } else if (/EdgA?|EdgiOS|Edge\//i.test(ua)) {
        browser = 'Edge'
    } else if (/OPR\/|Opera/i.test(ua)) {
        browser = 'Opera'
    } else if (/SamsungBrowser\//i.test(ua)) {
        browser = 'Samsung Internet'
    } else if (/DuckDuckGo\//i.test(ua)) {
        browser = 'DuckDuckGo'
    } else if (/Vivaldi\//i.test(ua)) {
        browser = 'Vivaldi'
    } else if (/Brave/i.test(ua)) {
        browser = 'Brave'
    } else if (/Firefox\/|FxiOS\//i.test(ua)) {
        browser = 'Firefox'
    } else if (/CriOS\/|Chrome\//i.test(ua)) {
        browser = 'Chrome'
    } else if (/Safari\//i.test(ua)) {
        browser = 'Safari'
    } else if (/MSIE |Trident\//i.test(ua)) {
        browser = 'Internet Explorer'
    }

    // OS detection (check iOS/Android before macOS/Linux)
    let os = 'Unknown'
    if (isBot) {
        os = 'Bot'
    } else if (/iPhone|iPad|iPod|CPU OS /i.test(ua)) {
        os = 'iOS'
    } else if (/Android/i.test(ua)) {
        os = 'Android'
    } else if (/CrOS/i.test(ua)) {
        os = 'ChromeOS'
    } else if (/Windows NT|Win64|WOW64/i.test(ua)) {
        os = 'Windows'
    } else if (/Macintosh|Mac OS X/i.test(ua)) {
        os = 'macOS'
    } else if (/Linux/i.test(ua)) {
        os = 'Linux'
    }

    // Device type
    let device: DeviceType = 'Desktop'
    if (isBot) {
        device = 'Bot'
    } else if (/iPad|Tablet|PlayBook|Silk|(Android(?!.*Mobile))/i.test(ua)) {
        device = 'Tablet'
    } else if (/Mobile|iPhone|iPod|Android.*Mobile|Windows Phone|webOS|BlackBerry/i.test(ua)) {
        device = 'Mobile'
    } else if (os === 'Unknown' && browser === 'Other') {
        device = 'Unknown'
    }

    return { browser, os, device, is_bot: isBot }
}

export function extractReferrerHost(referrer: string | null | undefined): string {
    const raw = (referrer ?? '').trim()
    if (!raw) return 'Direct'
    try {
        const u = new URL(raw)
        return u.hostname || raw
    } catch {
        return raw.slice(0, 80)
    }
}
