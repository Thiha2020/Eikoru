# Image Vault: setup

1. Install Node.js 22.5 or newer.
2. Copy `.env.example` to `.env` and set `SESSION_SECRET` (a long random
   string, not the example placeholder), `ADMIN_USERNAME`, `ADMIN_PASSWORD`.
3. `npm install`
4. `npm run dev` (or `npm start`), then open http://localhost:3100

The admin account is created on the first start only. After that, the `ADMIN_*` values are ignored.

## Google Drive sync (optional)

New images uploaded to year folders in Google Drive appear in the vault
automatically. The sync watches year folders under `DRIVE_SYNC_SOURCE`
(a local Google Drive for Desktop mirror folder):

- A new year folder in Drive (e.g. `2027`) is created in `data/uploads/`.
- New images are copied into `data/uploads/<year>/` and registered in the
  database, so they are downloadable by code right away.
- Sync is copy-only: files are never deleted, and existing codes are
  never overwritten.
- Files must be named `<number>-<year>` (e.g. `1-2026.jpg`, PNG/WebP also
  allowed) and the code year must match the folder. Other names are
  skipped and logged.

Environment variables (see `.env.example`):

- `DRIVE_SYNC_ENABLED=1` — start the sync automatically with the server
  (default off when unset).
- `DRIVE_SYNC_SOURCE=<path>` — **parent** folder containing the year
  folders, e.g. `I:\Other computers\License Photo\TTP-PC`. Do not point
  it at `2026` itself, or a future sibling `2027` folder won't be found.
- `DRIVE_SYNC_YEARS=2026,2027` — only sync these year folders (unset =
  every year folder under the source).
- `DRIVE_SYNC_INTERVAL_MS=30000` — polling interval (default 30s).

Run it one of two ways (not both at the same time):

- **Admin panel:** open the admin panel, Files tab → *Drive Sync* section.
  Use **Start**/**Stop** to control polling and **Sync now** to run a pass
  immediately. Status and recent log lines refresh automatically.
- **Terminal:** `npm run sync:drive` in a separate terminal, or
  `node scripts/drive-sync.js --once` for a single pass.

Current local setup: `DRIVE_SYNC_ENABLED=1`,
source `I:\Other computers\License Photo\TTP-PC`, years `2026,2027`.

## Before deploying online (not done yet)

- The server binds to `127.0.0.1` only — put it behind an HTTPS reverse
  proxy (e.g. Caddy) on a machine with persistent disk for `data/`, and
  set `NODE_ENV=production` (secure session cookies require HTTPS).
- TODO once deployed behind a proxy: add `app.set('trust proxy', 1);` in
  `server.js` so per-IP rate limits see the real client IP.
- Back up `data/` (database + uploads) separately. Git covers code only:
  `.gitignore` excludes `.env`, `data/`, and `node_modules/`. A local git
  repository with an initial commit exists; no remote has been created yet.
