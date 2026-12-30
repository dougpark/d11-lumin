export function api(method: string, path: string, body?: unknown): Promise<Response> {
    const headers: Record<string, string> = {}
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    return fetch(path, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
    })
}

export async function apiError(res: Response): Promise<string> {
    const err = await res.json().catch(() => ({})) as { error?: string }
    return err.error || `HTTP ${res.status}`
}
