# Requirements: ParkPing Backend

**Defined:** 2026-12-15
**Core Value:** Anyone blocked by a parked vehicle can alert the owner in seconds and receive a live two-way reply without exposing either party's private contact information.

## v1 Requirements

### Authentication & Onboarding
- [ ] **AUTH-01**: User can register/onboard via `POST /api/auth/register` or atomic `POST /api/onboarding` with mobile number + password/PIN
- [ ] **AUTH-02**: User can log in via `POST /api/auth/login` using Bearer token or `HttpOnly` cookie session
- [ ] **AUTH-03**: User can update notification preferences and generate Telegram link codes

### Vehicle & Photo Security
- [ ] **VEH-01**: Owner can create, list, edit, pause/resume, and delete vehicles
- [ ] **VEH-02**: Owner can regenerate a vehicle's `qrToken`, immediately invalidating the old sticker URL
- [ ] **VEH-03**: Backend generates QR SVG and Data URL payloads via `GET /api/vehicles/:id/qr`
- [ ] **IMG-01**: Photo upload validates magic bytes/size (`<= 5MB`), strips all EXIF/GPS metadata, and stores safe WebP

### Public Scan & Two-Way Alerts
- [ ] **SCAN-01**: `GET /api/scan/:token` enforces strict zero-PII whitelist (no phone, email, telegramChatId, full name, or internal ownerId)
- [ ] **ALRT-01**: `POST /api/scan/:token/alert` enforces IP+token rate limits and blocks paused QR codes
- [ ] **ALRT-02**: Owner can reply via authenticated inbox or secret `ownerReplyToken`; scanner can poll status via `scannerViewToken`
- [ ] **NOTF-01**: Notification engine supports in-app inbox, Telegram Bot API, Email webhook/SMTP, and SMS stub adapter

## Traceability

| Requirement | Phase | Status |
|-------------|-------|--------|
| AUTH-01, AUTH-02, AUTH-03 | Phase 1 | Pending |
| VEH-01, VEH-02, VEH-03, IMG-01 | Phase 1 | Pending |
| SCAN-01, ALRT-01, ALRT-02, NOTF-01 | Phase 2 | Pending |

**Coverage:**
- v1 requirements: 11 total
- Mapped to phases: 11
- Unmapped: 0
