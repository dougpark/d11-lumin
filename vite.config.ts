import { defineConfig } from 'vite'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath } from 'node:url'

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url))

// Pages migrated off the Tailwind CDN. Each entry is built to dist/<name>.html.
const pages = {
    bookmarks: r('./web/bookmarks.html'),
    homepage: r('./web/homepage.html'),
    explore: r('./web/explore.html'),
    health: r('./web/health.html'),
    'health-report': r('./web/health-report.html'),
    food: r('./web/food.html'),
    notes: r('./web/notes.html'),
    chat: r('./web/chat.html'),
    drive: r('./web/drive.html'),
    news: r('./web/news.html'),
    admin: r('./web/admin.html'),
    cdn: r('./web/cdn.html'),
    settings: r('./web/settings.html'),
    analytics: r('./web/analytics.html'),
    start: r('./web/start.html'),
    login: r('./web/login.html'),
    verify: r('./web/verify.html'),
}

export default defineConfig({
    root: r('./web'),
    publicDir: r('./public'),
    plugins: [tailwindcss()],
    build: {
        outDir: r('./dist'),
        emptyOutDir: true,
        rolldownOptions: { input: pages },
    },
    server: {
        proxy: { '/api': 'http://localhost:8787' },
    },
})
