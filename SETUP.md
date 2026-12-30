# Image Vault: setup

## Prerequisites

1. Install Node.js 22.5 or newer.
2. Create a Google Cloud project and enable the Google Drive API (see below).
3. Copy `.env.example` to `.env` and fill in all values.
4. `npm install`
5. Run the database schema in Supabase SQL Editor (`SUPABASE_SCHEMA.sql`).
6. Run `npm start`, then open http://localhost:3100

The admin account is created on the first start only. After that, the `ADMIN_*` values are ignored.

---

## Google Cloud project setup

### 1. Create a project
- Go to https://console.cloud.google.com/
- Create a new project (or select an existing one).

### 2. Enable the Google Drive API
- In the Google Cloud Console, go to **APIs & Services** → **Library**.
- Search for **Google Drive API** and click **Enable**.

### 3. Create a service account
- Go to **IAM & Admin** → **Service Accounts**.
- Click **Create Service Account**.
- Give it a name (e.g. `image-vault-storage`).
- Click **Create and Continue**, then **Done**.

### 4. Create a service account key
- Click on the service account you created.
- Go to the **Keys** tab → **Add Key** → **Create new key**.
- Choose **JSON** format. The key file downloads automatically.
- Save it somewhere secure (e.g. `service-account.json` in your project folder — it is gitignored).
- In `.env`, set `GOOGLE_SERVICE_ACCOUNT_JSON` to the file path or the inline JSON content.

### 5. Create a root folder in Google Drive
- Go to https://drive.google.com/
- Create a folder (e.g. `Image Vault`) that will contain year subfolders.
- Open the folder and copy the ID from the URL:
  `https://drive.google.com/drive/folders/<FOLDER_ID>`
- Set `GOOGLE_DRIVE_ROOT_FOLDER_ID=<FOLDER_ID>` in `.env`.

### 6. Share the root folder with the service account
- In Google Drive, right-click the root folder → **Share**.
- Add the service account email (from the JSON key, `client_email` field).
- Give it **Editor** access (it needs to create folders and upload files).
- Click **Send**.

> If your files are in a personal My Drive and the service account can't see them, make sure you've shared the root folder with the service account email as Editor. If the service account approach doesn't work for your folders, ask before implementing OAuth.

---

## Environment variables (`.env`)

| Variable | Description |
|----------|-------------|
| `PORT` | Port to listen on (default 3100) |
| `NODE_ENV` | `development` or `production` |
| `SESSION_SECRET` | Long random string for session encryption |
| `ADMIN_USERNAME` | Admin username (seeded on first start only) |
| `ADMIN_PASSWORD` | Admin password (seeded on first start only) |
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_SERVICE_KEY` | Supabase service_role key |
| `GOOGLE_DRIVE_ROOT_FOLDER_ID` | Google Drive folder ID (image root) |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Service account key file path or inline JSON |
| `CACHE_MAX_MB` | Local cache size limit in MB (default 1000) |
| `DRIVE_SYNC_ENABLED` | Set `1` to enable automatic Drive polling |
| `DRIVE_SYNC_YEARS` | Comma-separated years to sync (default: all) |
| `DRIVE_SYNC_INTERVAL_MS` | Poll interval in ms (default 30000) |

---

## Database migration (existing local uploads)

If you have existing files in `data/uploads/`, run the migration script to upload them to Google Drive and update the database:

```bash
node scripts/migrate-to-drive.js
```

This is safe to re-run. It does not delete local files.

---

## Google Drive sync (optional)

Drive sync polls Google Drive (the cloud API) — it does **not** require Google Drive for Desktop or a local drive mirror folder.

- Enable with `DRIVE_SYNC_ENABLED=1`.
- It scans year folders under `GOOGLE_DRIVE_ROOT_FOLDER_ID/` and registers new files.
- Copy-only: files are never deleted, existing codes are never overwritten.
- Control via admin panel (Files tab → Drive Sync) or `node scripts/drive-sync.js --once`.

---

## Architecture

- **Google Drive**: Primary storage for image file bytes (source of truth).
- **Local cache (`data/cache/`)**: Temporary download cache, safe to delete at any time. Rebuilt on demand. LRU eviction at `CACHE_MAX_MB`.
- **Supabase**: Database metadata only (fileId, code, year, mimeType, size, md5Checksum, createdAt). No image bytes stored in Supabase.
- **No Google Drive for Desktop required**: All Drive access goes through the Drive API using a service account.

---

## Backup

Drive is now the primary copy of your images. Still back up your Supabase database separately — the database contains codes, metadata, and the mapping to Drive fileIds.
