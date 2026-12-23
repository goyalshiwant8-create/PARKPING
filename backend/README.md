# ParkPing Backend

Privacy-first parking QR backend API (Node.js + Express + TypeScript + `node:sqlite` + `sharp`).

## Setup & Run

```powershell
cd backend
copy .env.example .env
npm install
npm run dev
```

Server starts on `http://localhost:4000` (see `GET /api/health`).

## Verification

```powershell
npm run typecheck
npm test
npm run build
```

## Optional Free Notification Channels

1. **Telegram Bot (Instant & Free):**
   - Message `@BotFather` on Telegram, run `/newbot`, and set `TELEGRAM_BOT_TOKEN` + `TELEGRAM_BOT_USERNAME` in `.env`.
   - Owners can link their Telegram in one tap using `POST /api/auth/telegram/link-code` (or enter their numeric Chat ID in preferences).
2. **Email Relay (SMTP):**
   - Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, and `SMTP_FROM` in `.env`.
3. **In-App Inbox:**
   - Always works out of the box with zero external configuration (`GET /api/alerts` + `POST /api/alerts/:alertId/reply`).
