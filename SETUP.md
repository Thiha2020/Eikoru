# Image Vault: setup

1. Install Node.js 22.5 or newer.
2. Copy `.env.example` to `.env` and set `SESSION_SECRET`, `ADMIN_USERNAME`, `ADMIN_PASSWORD`.
3. `npm install`
4. `npm run dev` (or `npm start`), then open http://localhost:3100

The admin account is created on the first start only. After that, the `ADMIN_*` values are ignored.
