# Image Vault: current step

Recorded: 2026-12-27
Source: `SETUP.md` — the only project Markdown file. It lists 4 setup
steps and defines no further build/feature roadmap.

## Status against SETUP.md

- [x] 1. Install Node.js 22.5 or newer — installed: Node v26.4.0.
- [ ] 2. Copy `.env.example` to `.env` and set `SESSION_SECRET`,
      `ADMIN_USERNAME`, `ADMIN_PASSWORD` — `.env` exists and
      `PORT`/`ADMIN_*` are set, but `SESSION_SECRET` is still the
      example placeholder (`replace-with-a-long-random-string`).
- [x] 3. `npm install` — `node_modules/` is present (this fixed the
      earlier `Cannot find module 'express'` error).
- [x] 4. `npm run dev` (or `npm start`), open http://localhost:3100 —
      server is listening on port 3100 and returns HTTP 200;
      `data/app.db` exists, so the admin account was already created
      on first start. Use `npm run dev`, not `npm start dev`.

## Current step

Step 4 is running, with step 2 not fully finished: replace the
placeholder `SESSION_SECRET` in `.env` with a long random string.

## Next step to do

1. Set a real `SESSION_SECRET` in `.env` (existing sessions will be
   logged out; `ADMIN_*` values are ignored now that the admin exists).
2. Restart with `npm run dev` and open http://localhost:3100.
3. Log in as admin and smoke-test upload + code-based download.

`SETUP.md` has no step after this — define the next feature to build
here before starting it.
