# smart-ppe-camera-service

Camera registry, masked stream URLs, configuration sync, and health monitoring (`:8892` · `ppe_camera_db`) for **Smart PPE Monitoring**.

> Part of [`smart-ppe-monitoring`](https://github.com/smart-ppe-monitoring). See [`smart-ppe-infra`](https://github.com/smart-ppe-monitoring/smart-ppe-infra) ([Vietnamese overview](https://github.com/smart-ppe-monitoring/smart-ppe-infra/blob/develop/README.vi.md)) and [ADRs](https://github.com/smart-ppe-monitoring/smart-ppe-infra/tree/develop/docs/adr).

## Ownership & Responsibilities

- **Port / Database:** `:8892` · PostgreSQL 16 (`ppe_camera_db`, Prisma ORM, native UUIDv7 PKs)
- **Camera Registry:** Manages RTSP/HLS/`media://` camera records, site/zone assignment references (UUIDv7), and operational statuses.
- **Credential Masking:** Automatically masks embedded RTSP credentials (`rtsp://user:***@host`) across all HTTP responses.
- **Health & Monitoring:** Tracks camera connectivity status and exposes internal M2M endpoints protected by `requireInternalServiceToken`.
- **Auth & Architecture:** Offline RS256 JWKS verification + Redis revocation check; 5-layer module layout (`Route -> Validation (Zod) -> Controller -> Service -> Repository`).

## Local Setup & Verification

```bash
pnpm install
cp .env.example .env
pnpm run prisma:generate
pnpm run db:migrate:deploy
pnpm dev
```

```bash
pnpm exec tsc --noEmit
pnpm run build
pnpm test
```
