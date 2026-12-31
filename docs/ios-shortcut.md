# Save to Lumin — iOS & macOS Shortcut

Universal Share Sheet shortcut for iOS and macOS:
- **Webpages & URLs** (Safari, Indigo, Chrome, X, Reddit, News, Messages) → saved to **Lumin Bookmarks** via `POST https://d11.me/api/v1/posts` (with highlighted text captured from Safari as `short_description`).
- **Screenshots, Photos, Images, PDFs & Files** (iOS Screenshot preview, Photos, Files, macOS Finder Quick Actions) → uploaded to your **`Inbox` folder in Lumin Drive** (`/drive`) via `POST https://d11.me/api/v1/inbox` (auto-created on first use).

- **Generator script:** [scripts/generate-ios-shortcut.ts](../scripts/generate-ios-shortcut.ts)
- **Signed shortcut (served publicly):** [public/shortcuts/SaveToLumin.shortcut](../public/shortcuts/SaveToLumin.shortcut)
- **Download URL (after deploy):** `https://d11.me/shortcuts/SaveToLumin.shortcut`

---

## Install Instructions (iPhone, iPad, and Mac)

### 1. Create a Lumin API Token
1. Open **`https://d11.me/settings`** and go to **API Tokens**.
2. Create a new token:
   - **Name:** `iOS Shortcut` (or any label you prefer)
   - **Scopes:** check **`posts:write`**
3. Copy the generated token (it is only shown once).

### 2. Install the Shortcut
- **From your iPhone / iPad (Safari):**
  1. Open `https://d11.me/shortcuts/SaveToLumin.shortcut`.
  2. Tap **Download** (if prompted), then open the downloaded file to launch the **Shortcuts** app.
  3. Tap **Set Up Shortcut**, paste your `posts:write` API token when prompted, and tap **Add Shortcut**.
- **From your Mac (alternative):**
  1. Double-click `public/shortcuts/SaveToLumin.shortcut` (or open `https://d11.me/shortcuts/SaveToLumin.shortcut`).
  2. Click **Set Up Shortcut**, paste your `posts:write` token, and click **Add Shortcut**.
  3. With iCloud Sync enabled for Shortcuts, it will automatically appear on your iPhone and iPad.

### 3. Use from iOS & macOS
- **Bookmarks (Safari, Indigo, Chrome, Messages, etc.):**
  1. Tap **Share → SaveToLumin**.
  2. **Optional — capture highlighted text in Safari:** Highlight a passage first, then use **Safari's bottom toolbar Share button** (not the floating *"Share…"* option in the text-selection popup). The highlighted text is saved to the bookmark's description (`short_description`).
  3. You will receive a **"Saved to Lumin"** notification (or `Could not save: url already exists` on duplicates).
- **Screenshots, Photos, PDFs & Files:**
  1. Take a screenshot and tap its thumbnail (or select one or more photos/PDFs in Photos or Files).
  2. Tap **Share → SaveToLumin**.
  3. Each item uploads to your root **`Inbox`** folder in Lumin Drive (`/drive`) and shows a **"Saved to Lumin Inbox"** notification. (For screenshots, you can tap **Done → Delete Screenshot** afterward so it never clutters your Camera Roll.)
- **First run:** iOS will ask permission to access webpage contents / send data to `d11.me` — tap **Always Allow**.

### Updating or Rotating Your Token
If you rotate or revoke your token in Lumin Settings:
1. Open the **Shortcuts** app.
2. Tap `...` on **SaveToLumin** to edit it.
3. Replace the value in the very first **Text** action (`Lumin API Token`) with your new token.

---

## Building & Signing the Shortcut (Maintainer Steps on macOS)

Apple requires `.shortcut` files to be cryptographically signed before iOS or macOS will import them. Signing uses Apple's built-in `shortcuts` CLI on macOS (no paid Apple Developer account required).

### 1. Generate the unsigned plist
From the repository root (works on Linux or macOS):

```bash
bun run scripts/generate-ios-shortcut.ts
```

This writes `shortcuts/SaveToLumin.unsigned.shortcut`.

*(Optional flags: `--base-url https://d11.me` and `--out path/to/output.shortcut`.)*

### 2. Convert to binary plist and sign on macOS
Copy `shortcuts/SaveToLumin.unsigned.shortcut` to a Mac (or run directly if the repo is on your MacBook), then run:

```bash
# Convert XML plist to binary plist
plutil -convert binary1 \
  shortcuts/SaveToLumin.unsigned.shortcut \
  -o shortcuts/SaveToLumin.binary.shortcut

# Ensure destination folder exists
mkdir -p public/shortcuts

# Sign for public distribution (no Apple Developer account needed)
shortcuts sign --mode anyone \
  --input shortcuts/SaveToLumin.binary.shortcut \
  --output public/shortcuts/SaveToLumin.shortcut

# Clean up temporary binary plist
rm shortcuts/SaveToLumin.binary.shortcut
```

### 3. Deploy
```bash
bun run deploy
```

Vite copies `public/shortcuts/SaveToLumin.shortcut` into `dist/shortcuts/SaveToLumin.shortcut` during `bun run build:web`, and Cloudflare Workers Static Assets serves it at `https://d11.me/shortcuts/SaveToLumin.shortcut`.

### Security Note
Never hardcode an API token in [scripts/generate-ios-shortcut.ts](../scripts/generate-ios-shortcut.ts) or the signed `.shortcut` file. The shortcut uses `WFWorkflowImportQuestions` so each user pastes their own token locally during installation.
