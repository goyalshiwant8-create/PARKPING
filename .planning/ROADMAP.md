# Roadmap: ParkPing Backend

## Overview

Build a production-clean, privacy-hardened backend API for ParkPing (`backend/`) alongside a locked `API_CONTRACT.md` and `shared/types.ts` so OpenCode AI can develop `frontend/` independently without merge conflicts or contract drift.

## Phases

- [x] **Phase 1: Backend Foundation, Auth, Vehicles & Image Pipeline** - Express + TypeScript + `node:sqlite`, user auth, onboarding, vehicle CRUD, QR generation, and EXIF-stripping photo pipeline
- [x] **Phase 2: Public Scan, Two-Way Alerts, Notification Engine & Privacy Tests** - Zero-PII scan endpoint, rate-limited alert dispatch, Telegram/Email/in-app relay, two-way quick reply, and automated test suite

## Progress

| Phase | Plans Complete | Status | Completed |
|-------|----------------|--------|-----------|
| 1. Backend Foundation, Auth, Vehicles & Image Pipeline | 1/1 | Complete | 2026-12-24 |
| 2. Public Scan, Two-Way Alerts, Notification Engine & Privacy Tests | 1/1 | Complete | 2026-12-24 |
