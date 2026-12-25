# ParkPing

**Privacy-first parking QR stickers.** A vehicle owner prints a QR sticker for their windshield; anyone blocked by the vehicle scans it (no app, no login) and sends an anonymous alert with a reason and optional note. The owner is notified in-app, by Telegram, or by email and can send a 1-tap quick reply that appears live on the scanner's phone — **without phone numbers, emails, or full names ever being exposed**.

## Architecture

| Folder | Description |
| --- | --- |
| `backend/` | Node.js + Express + TypeScript API, PostgreSQL via `pg` (SQLite fallback for local dev), `sharp` (EXIF/GPS-stripping WebP pipeline stored in DB), `qrcode`, `zod`, Telegram Bot API, SMTP |
| `frontend/` | React 18 + Vite 6 + TypeScript + TailwindCSS SPA with Lamination Card Studio (PNG/SVG/print) |
| `shared/types.ts` | Shared TypeScript API contract types |
| `API_CONTRACT.md` | Endpoint contract and ownership rules |
| `.planning/` | Project requirements, roadmap and state |

## Features

- **Private by design:** public scan responses use a strict whitelist projection (label, type, masked/full plate, optional first name, photo, preset reasons). No phone, email, Telegram ID, user ID, or full name.
- **Owner accounts:** mobile + password/PIN login, Firebase Email + Password login (with email verification and password reset), 30-day HMAC session tokens via Bearer header or `HttpOnly` cookie.
- **Vehicle management:** add/edit/delete vehicles, EXIF-stripped photo upload, pause/resume QR with custom message, regenerate QR (invalidates old stickers), per-vehicle privacy toggles.
- **Public scan flow:** zero-login mobile page, 1-tap alert reasons, optional note, live 3-second polling for owner reply, rate limits (3 alerts / 10 min per IP+QR, global IP cap), 429 cooldown UI.
- **Two-way replies:** in-app inbox, Telegram quick reply, or secret-token reply link; scanner sees the owner reply live.
- **Notification channels:** In-app (always available), Telegram Bot (HTML-safe messages), SMTP email, Phone Web Push (100% free forever, installable PWA, lock-screen alerts even when the browser is closed). In-app remains the fallback.
- **Card Studio:** 3:4 print-ready sticker, high-res PNG export (2160×2880), SVG download, copy scan link, print at 3.75 × 5 in.
- **Security:** scrypt password hashes, timing-safe secret comparisons, helmet + CORS allowlist, Zod validation, parameterized SQL, ownership-scoped queries, rate limiters, image magic-byte validation and metadata stripping.

## Quick Start

Requirements: Node.js 20.12+ (tested on Node 26) and npm.

### Backend

```powershell
cd backend
copy .env.example .env
npm install
npm run dev          # http://localhost:4000
# production:
npm run build
npm start
```

### Frontend

```powershell
cd frontend
copy .env.example .env
npm install
npm run dev          # http://localhost:5173 (proxies /api and /uploads to :4000)
```

Production build:

```powershell
cd frontend
npm run build
```

## Environment

See `backend/.env.example` and `frontend/.env.example`.

Key backend variables:

- `DATABASE_URL` — PostgreSQL connection string (free Neon/Supabase/Render Postgres, e.g. `postgresql://user:pass@host/db?sslmode=require`). Required on Render Free so data survives restarts/sleep. When unset, local development falls back to SQLite at `DB_PATH` (default `./data/parkping.sqlite`).
- `SESSION_SECRET` — long random string for signing session tokens (required in production).
- `FRONTEND_ORIGIN` — public frontend URL (CORS, QR scan links, reply links).
- `TRUST_PROXY` — reverse-proxy hops (default `1`; set `false` when directly exposed) so per-IP rate limits use real client IPs.
- `COOKIE_SECURE` — `true` when served over HTTPS (defaults to true with `NODE_ENV=production`).
- `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME` (optional — auto-discovered via `getMe`), `TELEGRAM_WEBHOOK_SECRET`.
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`.
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` — optional Web Push keys. Generate once with `npx web-push generate-vapid-keys` inside `backend/` and paste into `backend/.env` (never commit real keys). `VAPID_SUBJECT` defaults to `mailto:alerts@parkping.local`.
- `FIREBASE_PROJECT_ID` — enables `/api/auth/firebase-login` (see `FIREBASE_AUTH_SETUP.md`).

Frontend variables:

- `VITE_API_URL` — backend origin when frontend and backend are hosted on different origins (e.g. Vercel frontend + Render backend). Leave empty in dev.
- `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID` — Firebase web config for Email + Password login.

### Telegram Setup

1. Create a bot with `@BotFather` and put its token in `backend/.env` as `TELEGRAM_BOT_TOKEN` (optionally set `TELEGRAM_BOT_USERNAME`).
2. Set the Telegram webhook to `https://<your-api-domain>/api/integrations/telegram/webhook` with a `secret_token`, and put the same value in `TELEGRAM_WEBHOOK_SECRET`.
3. In the app: **Settings → Telegram quick replies → Link Telegram → Open Telegram** (sends `/start LINK-...` to the bot). The Linked badge updates automatically.
4. If Telegram is not configured, Settings shows a clear message instead of issuing an unusable link code.

## Verification

```powershell
cd backend
npm run typecheck
npm test
npm run build

cd ../frontend
npm run typecheck
npm run build
```

## Routes

- `/` — landing page
- `/login` — login, sign up, Firebase Email + Password
- `/create` — add a vehicle (auth required)
- `/dashboard` — vehicles, alert inbox, settings (auth required)
- `/v/:token` (alias `/scan/:qrId`) — public scan & alert page
- `/reply` / `/reply/:replyToken` — owner quick reply page
