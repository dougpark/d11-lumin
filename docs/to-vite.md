## Tier 1 — Biggest Visual & Maintainability Wins

/chat (chat.html — 1,767 lines) — Best visual upgrade. Like /notes used to be, /chat is still on that older shadcn/mobile-shell base (public/chat/styles/). Moving it to Vite + Gemini-Modern would make the whole Lumin suite feel cohesive.

/drive (drive.html — 2,575 lines) — Heavy interactive file manager (uploads, previews, tags, search). Big benefit from TypeScript + compiled Tailwind v4 + taking 2,500+ lines out of the Worker bundle.

/ & /add (app.html — 2,718 lines) — Your core daily bookmarks dashboard and largest active file. Migrating it eliminates Tailwind CDN flicker on every bookmarklet clip and cleans out the leftover inline login/register markup now handled by /login.

## Tier 2 — Solid Everyday / Deduplication Wins

/admin (admin.html — 1,412 lines) & /settings (settings.html — 1,267 lines) — Multi-tab management pages with lots of forms and state; great fit for web/lib/ helpers.

/h/:id & /m/:id (homepage.html — 1,264 lines + m.html — 1,369 lines) — Two large pages with heavy duplicated logic that could share a single module in web/lib/.

/e & /he (explore.html + hexplore.html — 630 lines each) & /n (news.html — 788 lines) — explore and hexplore are nearly identical copies that would deduplicate cleanly under Vite.