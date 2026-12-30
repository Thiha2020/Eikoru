# Image Vault: current step

Recorded: 2026-12-30

## Status

### Completed

- [x] 1. Install Node.js 22.5 or newer — Node v26.4.0.
- [x] 2. Copy `.env.example` to `.env` and set `SESSION_SECRET`, `ADMIN_USERNAME`, `ADMIN_PASSWORD` — `.env` exists with real values.
- [x] 3. `npm install` — `node_modules/` present.
- [x] 4. `npm start` — server listening on `http://0.0.0.0:3100`.
- [x] **Supabase migration** — Replaced SQLite/local-disk storage with Supabase PostgreSQL + Supabase Storage:
  - `db.js` — uses `@supabase/supabase-js` (service role key)
  - `lib/storage.js` — uploads/downloads via Supabase Storage bucket `uploads`
  - `lib/sessionStore.js` — in-memory `MemoryStore` (sessions reset on restart)
  - `routes/files.js` — download redirects to Supabase signed URL
  - `routes/admin.js` — upload/update/delete/renumber via Supabase Storage; removed Drive Sync and unregistered-files features
  - `routes/auth.js` — uses `getUserByUsername()` from new db layer
  - `middleware/requireLogin.js` — async `getUserById()` via Supabase
  - `server.js` — async startup (`migrate`, `ensureBucket`, `seedAdmin`), listens on `0.0.0.0`
  - `package.json` — added `@supabase/supabase-js`, removed `sync:drive` script
  - `SUPABASE_SCHEMA.sql` — SQL to create `users`, `files`, `sessions` tables in Supabase SQL Editor
  - `.env.example` — Supabase env vars documented
  - `render.yaml` — updated (no persistent disk needed)
- [x] **Self-hosting** — app running locally at `http://localhost:3100` via `npm start`.
  - Supabase tables created via SQL Editor.
  - Private `uploads` bucket created in Supabase Storage.
  - Admin account seeded on first start (`admin` / `H@wely2027`).

### In progress / Next

- [ ] Smoke-test locally: log in as admin, upload image, download by code.
- [ ] Optional: Deploy to Glitch or Koyeb (free, no credit card) for online access.
- [ ] Optional: Set up Tailscale for remote access to self-hosted instance.

## Environment variables (`.env`)

```
PORT=3100
NODE_ENV=production
SESSION_SECRET=<long-random-string>
ADMIN_USERNAME=admin
ADMIN_PASSWORD=<strong-password>
SUPABASE_URL=https://<project-ref>.supabase.co
SUPABASE_SERVICE_KEY=<service-role-key>
SUPABASE_STORAGE_BUCKET=uploads
```

## Notes

- Admin account is seeded only on the **first start**. `ADMIN_*` values are ignored afterward.
- Sessions are **in-memory** — restarting the app logs out all users.
- Data (database + uploads) lives in **Supabase**, not locally.
- Drive sync removed (required local Windows drive, incompatible with Supabase).
- Git repo: `https://github.com/Thiha2020/Eikoru` (branch: master)
