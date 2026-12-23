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
- **Auth Mechanism:**
  - `POST /api/auth/register`, `POST /api/auth/login`, and `POST /api/onboarding` return `{ token, user, ... }` AND set an `HttpOnly` cookie (`parkping_session`).
  - Frontend should store `token` (e.g. `localStorage`) and attach `Authorization: Bearer <token>` on authenticated requests (and also pass `credentials: 'include'`).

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
`VALIDATION_ERROR` (400), `UNAUTHORIZED` (401), `FORBIDDEN` (403), `NOT_FOUND` (404), `QR_NOT_FOUND` (404), `PHONE_ALREADY_EXISTS` (409), `QR_PAUSED` (409), `INVALID_IMAGE` (400), `FILE_TOO_LARGE` (413), `RATE_LIMITED` (429).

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
- `GET /api/auth/me` *(Auth required)*
  - **200:** `{ user: OwnerProfile }`
- `PATCH /api/auth/preferences` *(Auth required)*
  - **Body (JSON):** `{ name?, email?, telegramChatId?, notifyTelegram?, notifyEmail?, notifyInApp? }`
  - **200:** `{ user: OwnerProfile }`
- `POST /api/auth/telegram/link-code` *(Auth required)*
  - **200:** `TelegramLinkCodeResponse` (`{ linkCode, expiresAt, botUsername, deepLinkUrl }`)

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
2. `/create` — Self-service onboarding form (Name, Mobile Number, Password/PIN, Vehicle Number, Vehicle Label/Type, Vehicle Photo upload with preview) -> generates QR & opens Printable/Lamination Card Studio.
3. `/login` — Owner login (Mobile Number + Password/PIN).
4. `/dashboard` — Owner vehicles list, add new vehicle, edit photo/privacy toggles, pause/resume QR, regenerate QR, Lamination Card Studio (high-res PNG / print-ready PDF download), and live Alert Inbox with 1-tap quick replies.
5. `/v/:token` — **Mobile-first zero-login Scan Page**:
   - Shows car photo, masked plate, vehicle label, paused banner (if paused).
   - 1-tap alert reason buttons + optional note -> sends alert -> shows live polling card for owner's reply (*"Coming in 2 mins"*).
   - Bottom growth CTA: *"अपनी गाड़ी के लिए भी ऐसा प्राइवेट QR बनवाएँ — Free में!"* linking to `/create`.
6. `/reply` — Quick-reply landing page reading `?alertId=...&token=...` from notification links so owners can reply in 1 tap.
