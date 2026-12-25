# ParkPing — Locked API Contract & Multi-Agent Ownership Rules

> **STRICT OWNERSHIP BOUNDARY (DO NOT VIOLATE):**
> - **Antigravity (Backend Agent)** owns: `backend/`, `shared/types.ts`, `API_CONTRACT.md`, `.planning/`
> - **OpenCode AI (Frontend Agent)** owns: `frontend/`
> - **OpenCode AI MUST NOT edit or delete** any file inside `backend/`, `shared/types.ts`, `API_CONTRACT.md`, or `.planning/`.
> - **Antigravity MUST NOT edit** any file inside `frontend/`.

---

## 1. Local Dev Setup & Proxy Rules

- **Backend Base URL:** `http://localhost:4000`
- **Frontend Dev URL:** `http://localhost:5173` (Vite) or `http://localhost:3000` (Next.js)
- **CORS:** Backend allows `http://localhost:5173`, `http://localhost:3000`, and `FRONTEND_ORIGIN` from `.env` with `credentials: true`.
- **Recommended Frontend Proxy:** Proxy `/api` and `/uploads` to `http://localhost:4000` so relative URLs like `/api/auth/login` and `/uploads/vehicles/...` work identically in dev and production.
- **Privacy boundary for assets:** Backend returns relative asset paths such as `photoUrl: "/uploads/vehicles/<file>.webp"`. In dev the frontend proxies `/api` and `/uploads` to `http://localhost:4000`; in split-origin production set `VITE_API_URL` and resolve asset paths against it (implemented via `assetUrl()` in `frontend/src/lib/api.ts`).
- **Auth Mechanism:**
  - `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/firebase-login`, and `POST /api/onboarding` return `{ token, user, ... }` AND set an `HttpOnly` cookie (`parkping_session`).
  - Frontend should store `token` (e.g. `localStorage`) and attach `Authorization: Bearer <token>` on authenticated requests (and also pass `credentials: 'include'`).
  - In production (`NODE_ENV=production` or `COOKIE_SECURE=true`) the session cookie is marked `Secure`.

---

## 2. Shared TypeScript Contract

All request/response types live in `shared/types.ts`. Frontend should import or mirror types strictly from `shared/types.ts`.

### Uniform Error Format
Every non-2xx response returns JSON matching `ApiErrorResponse`:
```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Human readable error message",
    "details": {}
  }
}
```
Common error codes:
`VALIDATION_ERROR` (400), `UNAUTHORIZED` (401), `FORBIDDEN` (403), `NOT_FOUND` (404), `QR_NOT_FOUND` (404), `PHONE_ALREADY_EXISTS` (409), `EMAIL_ALREADY_EXISTS` (409), `EMAIL_AMBIGUOUS` (409), `CONFLICT` (409), `QR_PAUSED` (409), `INVALID_IMAGE` (400), `UPLOAD_ERROR` (400), `FILE_TOO_LARGE` (413), `PAYLOAD_TOO_LARGE` (413), `RATE_LIMITED` (429), `TELEGRAM_NOT_CONFIGURED` (503), `PUSH_NOT_CONFIGURED` (503), `NO_PUSH_SUBSCRIPTIONS` (400).

---

## 3. Endpoints

### A. Health
- `GET /api/health`
  - **200:** `{ "ok": true, "service": "parkping-backend", "timestamp": "..." }`

### B. All-in-One New User Onboarding (Create Account + Vehicle + Photo + QR)
- `POST /api/onboarding`
  - **Content-Type:** `multipart/form-data` (recommended when uploading photo) OR `application/json`
  - **Fields:**
    - `name` (string, 2-80 chars, required)
    - `phone` (string, valid phone e.g. 10-15 digits / `+91...`, required, stored privately)
    - `password` (string, min 4 chars so PIN or password both work, required)
    - `email` (string, optional)
    - `telegramChatId` (string, optional)
    - `plateNumber` (string, 4-20 chars, e.g. `DL01AB1234` or `DL 01 AB 1234`, required)
    - `vehicleType` (`'car' | 'suv' | 'bike' | 'scooter' | 'other'`, default `'car'`)
    - `vehicleLabel` (string, 2-80 chars, e.g. `White Swift Dzire`, required)
    - `showOwnerFirstName` (boolean or `'true'/'false'`, default `false`)
    - `showFullPlate` (boolean or `'true'/'false'`, default `false`)
    - `photo` (file, optional, JPG/PNG/WebP up to 5MB — EXIF/GPS metadata stripped automatically)
  - **201:** `OnboardingResponse` (`{ token, user, vehicle }`)

### C. Auth & Notification Preferences
- `POST /api/auth/register`
  - **Body (JSON):** `{ name, phone, password, email?, telegramChatId? }`
  - **201:** `AuthSuccessResponse` (`{ token, user }`)
- `POST /api/auth/login`
  - **Body (JSON):** `{ phone, password }`
  - **200:** `AuthSuccessResponse` (`{ token, user }`)
- `POST /api/auth/logout`
  - **200:** `{ ok: true }`
- `POST /api/auth/firebase-login`
  - **Body (JSON):** `{ idToken }` (Firebase Email + Password ID token; requires verified email and `FIREBASE_PROJECT_ID`)
  - Looks up the owner by linked `firebase_uid` first, then by normalized email (case-insensitive; ambiguous duplicate emails return `409 EMAIL_AMBIGUOUS`). Binds `firebase_uid` on first login.
  - **200:** `AuthSuccessResponse` (`{ token, user }`)
  - **404:** `USER_NOT_FOUND`; **401/400:** token verification failure
- `GET /api/auth/me` *(Auth required)*
  - **200:** `{ user: OwnerProfile }`
- `PATCH /api/auth/preferences` *(Auth required)*
  - **Body (JSON):** `{ name?, email?, telegramChatId?, notifyTelegram?, notifyEmail?, notifyPush?, notifyInApp? }`
  - **200:** `{ user: OwnerProfile }` (`OwnerProfile` includes `notifyPush`; push endpoints/keys are never exposed)
- `GET /api/auth/push/public-key`
  - **200:** `PushPublicKeyResponse` (`{ configured, publicKey }`) — public VAPID key for the browser Push API (`publicKey: null` when unconfigured)
- `POST /api/auth/push/subscribe` *(Auth required)*
  - **Body (JSON):** `PushSubscriptionPayload` from `PushSubscription.toJSON()` (`{ endpoint, keys: { p256dh, auth }, expirationTime? }`)
  - Upserts the subscription for the current owner keyed by unique `endpoint`; never returns endpoint/keys.
  - **201:** `{ ok: true, subscription: { id, createdAt } }`
- `DELETE /api/auth/push/subscribe` *(Auth required)*
  - **Body (JSON, optional):** `{ endpoint }` (or `?endpoint=...` query). Deletes that device's subscription for the current owner, or all of the current owner's subscriptions when omitted.
  - **200:** `{ ok: true, removed }`
- `POST /api/auth/push/test` *(Auth required)*
  - Sends a sample "ParkPing test notification" to all saved devices of the current owner.
  - **200:** `{ ok, sent, failed, removed }`; **400 `NO_PUSH_SUBSCRIPTIONS`**; **503 `PUSH_NOT_CONFIGURED`**
- `POST /api/auth/telegram/link-code` *(Auth required)*
  - Generates a short-lived (15 min) `LINK-<16 hex>` code, or resolves the bot username via Telegram `getMe` when only `TELEGRAM_BOT_TOKEN` is set.
  - **200:** `TelegramLinkCodeResponse` (`{ linkCode, expiresAt, botUsername, deepLinkUrl }`)
  - **503:** `TELEGRAM_NOT_CONFIGURED` when neither `TELEGRAM_BOT_TOKEN` nor `TELEGRAM_BOT_USERNAME` is configured

### G. Telegram Webhook Integration
- `POST /api/integrations/telegram/webhook`
  - Called by Telegram (not the frontend). If `TELEGRAM_WEBHOOK_SECRET` is set, requests must include the matching `X-Telegram-Bot-Api-Secret-Token` header (else `401`).
  - Handles `/start [@BotName] LINK-<hex>` messages: binds `chat.id` to the owner's account (one chat → one account) and sends a confirmation message.
  - Rate-limited per chat; always returns `200 { ok: true }` for non-secret errors so Telegram does not retry.

### D. Owner Vehicles & QR Management *(Auth required)*
- `GET /api/vehicles`
  - **200:** `{ vehicles: OwnerVehicle[] }`
- `POST /api/vehicles`
  - **Content-Type:** `multipart/form-data` OR `application/json`
  - **Fields:** `{ plateNumber, vehicleType, vehicleLabel, showOwnerFirstName?, showFullPlate?, photo? }`
  - **201:** `{ vehicle: OwnerVehicle }`
- `GET /api/vehicles/:id`
  - **200:** `{ vehicle: OwnerVehicle }`
- `PATCH /api/vehicles/:id`
  - **Body (JSON):** `{ plateNumber?, vehicleType?, vehicleLabel?, showOwnerFirstName?, showFullPlate?, isActive?, pausedMessage? }`
  - **200:** `{ vehicle: OwnerVehicle }`
- `POST /api/vehicles/:id/photo`
  - **Content-Type:** `multipart/form-data` (field name: `photo`)
  - **200:** `{ vehicle: OwnerVehicle }`
- `DELETE /api/vehicles/:id/photo`
  - **200:** `{ vehicle: OwnerVehicle }`
- `POST /api/vehicles/:id/regenerate-qr`
  - Invalidates old QR link and generates a brand-new `qrToken`.
  - **200:** `{ vehicle: OwnerVehicle }`
- `DELETE /api/vehicles/:id`
  - **200:** `{ ok: true }`
- `GET /api/vehicles/:id/qr?origin=http://localhost:5173&format=json|svg`
  - **200 (json):** `VehicleQrPayload` (`{ scanUrl, scanPath, qrSvg, qrDataUrl }`)
  - **200 (svg):** raw `image/svg+xml`

### E. Public Scan & Anonymous Alert Flow *(NO Auth Required — Strict Zero-PII Boundary)*
- `GET /api/scan/:token`
  - **NEVER** returns `phone`, `email`, `telegramChatId`, `ownerId`, or `ownerFullName`.
  - **200:** `PublicScanVehicle`
  - **404:** `QR_NOT_FOUND`
- `POST /api/scan/:token/alert`
  - **Body (JSON):** `CreateScanAlertRequest` (`{ reasonCode, message?, scannerHint? }`)
  - Rate-limited per IP + QR token (`429 RATE_LIMITED`). Returns `409 QR_PAUSED` if owner paused QR.
  - **201:** `CreateScanAlertResponse` (`{ alertId, scannerViewToken, status, deliveryChannels, createdAt }`)
- `GET /api/scan/:token/alerts/:alertId?viewToken=<scannerViewToken>`
  - Used by the scanner's mobile page to poll for the owner's 2-way quick reply!
  - **200:** `PublicAlertStatus`

### F. Owner Alert Inbox & 2-Way Quick Reply
- `GET /api/alerts` *(Auth required; optional query `?vehicleId=...&unreadOnly=true`)*
  - **200:** `{ alerts: OwnerAlertItem[] }`
- `GET /api/alerts/reply-preview?replyToken=<ownerReplyToken>` *(Public via secret `replyToken`)*
  - **200:** `{ alert: OwnerAlertReplyPreview }`
- `POST /api/alerts/:alertId/reply` *(Auth required OR `ownerReplyToken` in body)*
  - **Body (JSON):** `ReplyToAlertRequest` (`{ quickReplyCode, customReply?, ownerReplyToken? }`)
  - **200:** `{ alert: OwnerAlertItem }`

---

## 4. Required Frontend Routes (For OpenCode AI)

1. `/` — Landing page explaining privacy-first parking QR + clear **"Generate Your QR"** CTA + Login option.
2. `/create` — Auth-gated self-service vehicle setup (Vehicle Number, Vehicle Label/Type, Vehicle Photo upload with preview, privacy toggles) -> generates QR & opens Printable/Lamination Card Studio. New-owner sign-up (Mobile Number + Password/PIN + Name) happens on `/login`'s Sign up tab or through the atomic `POST /api/onboarding` API.
3. `/login` — Owner login (Mobile Number + Password/PIN) plus Firebase Email + Password login/reset and Sign up tab.
4. `/dashboard` — Owner vehicles list, add new vehicle, edit photo/privacy toggles, pause/resume QR, regenerate QR, Lamination Card Studio (high-res PNG / print-ready PDF download), and live Alert Inbox with 1-tap quick replies.
5. `/v/:token` — **Mobile-first zero-login Scan Page**:
   - Shows car photo, masked plate, vehicle label, paused banner (if paused).
   - 1-tap alert reason buttons + optional note -> sends alert -> shows live polling card for owner's reply (*"Coming in 2 mins"*).
   - Bottom growth CTA: *"अपनी गाड़ी के लिए भी ऐसा प्राइवेट QR बनवाएँ — Free में!"* linking to `/create`.
6. `/reply` — Quick-reply landing page reading `?alertId=...&token=...` from notification links so owners can reply in 1 tap.
