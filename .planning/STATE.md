# State: ParkPing

## Current Position
- Active Phase: Phase 1 (Backend Foundation)
- Contract Locked: `API_CONTRACT.md`, `shared/types.ts`
- Ownership: Antigravity (`backend/`), OpenCode AI (`frontend/`)

## Decisions
- `node:sqlite` built-in storage for zero Windows native build issues
- `sharp` WebP conversion for automatic EXIF/GPS metadata removal
- Dual Bearer + `HttpOnly` cookie session support for smooth Vite/Next proxy or CORS integration
