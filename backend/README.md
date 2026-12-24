# ParkPing Backend

Privacy-first parking QR backend API (Node.js + Express + TypeScript + PostgreSQL via `pg` with `node:sqlite` local fallback + `sharp`).

## Setup & Run

```powershell
cd backend
copy .env.example .env
npm install
npm run dev          # development (tsx watch)
# or
npm run build
npm start            # runs dist/backend/src/server.js
```

Server starts on `http://localhost:4000` (see `GET /api/health`).

Required production environment variables:

- `DATABASE_URL` — PostgreSQL connection string (free Neon/Supabase/Render Postgres). Required on Render Free so users, vehicles, QR tokens, alerts, and base64 WebP vehicle photos survive restarts and cold sleeps. Leave unset locally to use SQLite (`DB_PATH`).
- `SESSION_SECRET` — long random string used to sign 30-day session tokens.
- `FRONTEND_ORIGIN` — public URL of the frontend (used for CORS, QR scan links, and reply links).
- `TRUST_PROXY=1` behind Render/Railway/Vercel/Nginx so per-IP rate limiting sees real client IPs.
- `COOKIE_SECURE=true` when served over HTTPS (defaults to true when `NODE_ENV=production`).

## Verification

```powershell
npm run typecheck
npm test
npm run build
```

## Optional Free Notification Channels

1. **Telegram Bot (Instant & Free):**
   - Message `@BotFather` on Telegram, run `/newbot`, and set `TELEGRAM_BOT_TOKEN` (and optionally `TELEGRAM_BOT_USERNAME`) in `.env`.
   - If `TELEGRAM_BOT_USERNAME` is omitted, the backend discovers it automatically via Telegram's `getMe` endpoint.
   - Owners link Telegram from **Settings → Telegram quick replies** (`POST /api/auth/telegram/link-code`) and tapping **Open Telegram** or sending `/start LINK-...` to the bot.
   - Point the bot webhook at `https://<your-api-domain>/api/integrations/telegram/webhook` and pass a `secret_token`; set the same value as `TELEGRAM_WEBHOOK_SECRET` in `.env`.
   - When Telegram is not configured, the link-code endpoint returns `503 TELEGRAM_NOT_CONFIGURED` with a clear message instead of issuing a dead code.
2. **Email Relay (SMTP):**
   - Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, and `SMTP_FROM` in `.env`.
3. **In-App Inbox:**
   - Always works out of the box with zero external configuration (`GET /api/alerts` + `POST /api/alerts/:alertId/reply`).

## Firebase Email Login

Set `FIREBASE_PROJECT_ID` to your Firebase project ID. `POST /api/auth/firebase-login` verifies the Firebase ID token (including `email_verified`) and looks up the ParkPing account by linked `firebase_uid` or normalized email. See `../FIREBASE_AUTH_SETUP.md`.
