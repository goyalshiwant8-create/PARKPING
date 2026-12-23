# State: ParkPing

## Current Position
- Active Phase: Phase 1 & 2 implemented (verification passing)
- Contract Locked: `API_CONTRACT.md`, `shared/types.ts`
- Ownership: Antigravity (`backend/`), OpenCode AI (`frontend/`)
- Last verified: 2026-12-24 — backend typecheck, 5/5 tests, `npm run build` + `npm start` health check; frontend typecheck + production build (route-split bundles)

## Decisions
- `node:sqlite` built-in storage for zero Windows native build issues
- `sharp` WebP conversion for automatic EXIF/GPS metadata removal
- Dual Bearer + `HttpOnly` cookie session support for smooth Vite/Next proxy or CORS integration
- `TRUST_PROXY` (default 1) and production `Secure` cookies for correct per-IP rate limiting behind proxies
- Telegram HTML parse mode with escaped values; bot username auto-resolved via `getMe`; optional webhook secret
- Frontend resolves backend asset paths through `assetUrl()` so `VITE_API_URL` works on split origins

## Known Setup Requirements
- `backend/.env` needs `TELEGRAM_BOT_TOKEN` (and webhook secret) before Telegram linking/notifications work; the UI now clearly reports `TELEGRAM_NOT_CONFIGURED` until then.
- Production: set `SESSION_SECRET`, `FRONTEND_ORIGIN`, `NODE_ENV=production` (or `COOKIE_SECURE=true`), and `VITE_API_URL` on the frontend.
