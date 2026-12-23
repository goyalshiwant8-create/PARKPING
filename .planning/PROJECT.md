# ParkPing

## What This Is

ParkPing is a privacy-first parking QR sticker web platform. Vehicle owners register their vehicle details and photo to generate a lamination-ready QR card, while blocked drivers scan the QR to notify the owner anonymously without ever seeing the owner's mobile number or email.

## Core Value

Anyone blocked by a parked vehicle can alert the owner in seconds and receive a live two-way reply without exposing either party's private contact information.

## Requirements

### Validated

- [x] **AUTH-01**: New users can onboard with name, mobile number, PIN/password, vehicle plate, label/type, and vehicle photo (via `/login` Sign up + `/create`, or atomic `POST /api/onboarding`)
- [x] **AUTH-02**: Registered owners can log in with mobile number and PIN/password (or Firebase Email Link) and manage notification preferences
- [x] **VEH-01**: Owners can create, edit, pause/resume, delete vehicles, and regenerate QR tokens
- [x] **IMG-01**: Uploaded vehicle photos are validated, resized, and stripped of all EXIF/GPS metadata
- [x] **SCAN-01**: Public scan endpoint returns vehicle photo/label/masked plate and NEVER leaks PII
- [x] **ALRT-01**: Blocked drivers can trigger rate-limited alerts and poll for live owner quick replies
- [x] **NOTF-01**: Notification engine dispatches alerts via in-app inbox, Telegram Bot API, and SMTP Email
- [x] **UI-01**: Frontend implements landing, auth, create, dashboard/inbox/settings, card studio, scan, reply and 404 routes

### Active

(None — v1 complete; optional future work: SMS/WhatsApp adapters, push notifications)

### Out of Scope

- Paid SMS/WhatsApp gateway billing in v1 — deferred to v2 plugin adapters due to per-message cost and DLT/Business API approval
- Native iOS/Android mobile apps — web/PWA scan flow requires zero app install

## Context

- Multi-agent build split: Antigravity owns `backend/`, `shared/types.ts`, and `API_CONTRACT.md`; OpenCode AI owns `frontend/`.
- Runtime: Windows workspace with Node.js v26.14.0 (`node:sqlite` built-in), npm 11.21.3, git 2.55.0.

## Constraints

- **Privacy**: Owner phone, email, and Telegram chat ID must never appear in QR payloads or public endpoints.
- **Boundary**: Strict folder separation (`backend/` vs `frontend/`) locked via `API_CONTRACT.md`.

## Key Decisions

| Decision | Rationale | Outcome |
|----------|-----------|---------|
| Separate `backend/` + `frontend/` with locked `API_CONTRACT.md` | Prevents Antigravity and OpenCode AI from creating merge conflicts | Complete |
| Node.js + Express + TypeScript + `node:sqlite` | Zero native build toolchain issues on Windows Node 26 | Complete |
| Image sanitization with `sharp` (WebP re-encode) | Automatically strips EXIF GPS metadata and rejects malformed image uploads | Complete |
| `TRUST_PROXY` + production secure cookie config | Per-IP rate limiting and cookies behave correctly behind cloud proxies | Complete |
| Telegram HTML parse mode + escaped values + secret webhook verification | Prevents Telegram parse errors and webhook abuse | Complete |

---
*Last updated: 2026-12-24 after full verification and error fixes*
