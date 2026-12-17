# AGENTS.md

CrossRental is the Sanghvi Movers crane cross-rental portal: React SPA in `frontend/`, Express + Prisma API in `backend/`. `CLAUDE.md` holds the detailed architecture and domain flow, and `design.md` is the design system. Read both before non-trivial work.

## Repo shape

- `backend/` and `frontend/` are independent npm packages. The root `package.json` is **not** a workspace (it only has a dev dependency). Run every command inside the package directory.
- The Prisma client is generated and committed under `backend/src/generated/prisma`. Import from `../generated/prisma/client` (or `src/generated/...`), **never** `@prisma/client`. Run `npm run prisma:generate` after editing `schema.prisma`; don't hand-edit generated files.
- `.env` files are per-package: `backend/.env` for local dev, root `.env` for Docker Compose. `backend/src/config/env.ts` validates all env at import time, so add any new variable there and in `.env.example`.

## Commands

Backend (`cd backend`):
- `npm run dev` — nodemon + ts-node on port 4000 (`PORT`). Needs a running Postgres.
- `npx tsc --noEmit -p .` — type-check. This is the backend lint/verify step; there is no ESLint script.
- `npm run prisma:migrate` (dev), `npm run prisma:deploy` (apply), `npm run seed`.
- `npm run seed` is idempotent; rerun it after adding an email template.
- `npm run doctor` — read-only check of env, DB and seeded users.
- `npm test` — vitest. It **throws without `TEST_DATABASE_URL`**. Tests live at `src/**/*.test.ts`; there are currently none (the suite was deleted on purpose — don't recreate it unless asked). Run one with `npx vitest run path/to/file.test.ts`.
- `npm run prisma:migrate` replays migrations against `SHADOW_DATABASE_URL` (set in `backend/prisma.config.ts`).

Frontend (`cd frontend`):
- `npm run dev` — Vite on 5173; `/api` is proxied to `VITE_API_PROXY` (default `http://localhost:4000`).
- `npm run lint` — actually `tsc --noEmit`. Known pre-existing errors live in `src/lib/reportView.ts` and `src/routes/app/reports.tsx`; don't treat them as regressions.
- `npm run build`.

Verification order: backend typecheck, then frontend lint, then a focused test only if one exists. There is no CI test run.

## Backend conventions

- Layering: `routes/*.routes.ts` → `controllers/*.controller.ts` (thin, wrapped in `asyncHandler`) → `services/*.service.ts` (business logic + all DB access). Request schemas are in `validation/*Fields.ts`, applied by `middleware/validate.ts`.
- Errors: throw `AppError(status, code, details)` from `middleware/errorHandler.ts`. Only `AppError` messages reach the client; anything else becomes a generic 500. The frontend branches on `code` and maps `details[] = {path, message}` onto form fields, so codes and wording are user-facing.
- Auth: JWT with roles `vendor_user`, `admin_user`, `sales_user`; capabilities are data in `utils/rbac.ts` (`requireCapability`, `requireInternalUser`). Vendor isolation goes through `vendorScopeOf(req)` and `requireVendorOwnership`; a vendor guessing another vendor's row gets 404, not 403.
- **The backend is the only access gate.** The frontend never filters by role; it renders what the API returns and uses server-computed `allowedActions`.
- Current vendor auth: vendors sign in with their vendor code (`VN-000001`) or email + password. Invitation creates the vendor, a login with a temporary password, and a 7-day activation link. Accounts lock after 5 wrong passwords; only a password reset unlocks them. Internal users are OTP-only and never get a password hash. Unapproved vendors can reach only `/api/onboarding` and `/api/auth/` — see `requireAuth` in `middleware/auth.ts` before adding portal routes.
- Onboarding is invite-gated; there is no public sign-up. Token-only registration links were retired (`/onboarding/start` now shows a retired-link message). The vendor form always resolves the vendor from the session, never from a request body id.
- Every significant action should write `audit.service.ts`; outgoing mail is recorded in `EmailLog`. Don't log passwords or temporary credentials.
- Background jobs run in-process via node-cron (`job/scheduler.ts`, `job/registerJobs.ts`). Runtime settings live in `AppSetting` (`utils/settings.ts`).
- Rate limiting is both global (`apiLimiter` on `/api`) and per credential route (`middleware/rateLimiter.ts`, keyed by IP + account name).

Core domain flow: Enquiry → `EnquiryLineItem`s → discovery/recommendation → RFQ per line (`RfqVendorRecipient`) → `QuoteThread` per RFQ × vendor crane (versioned `Quotation`s; statuses `WAITING_FOR_VENDOR`, `WAITING_FOR_SML`, `VENDOR_ACCEPTED`, `AWARDED`, `CLOSED`) → award books a `Reservation`. Inbound vendor email (IMAP) and WhatsApp replies are parsed into `InboundReply`.

## Frontend conventions

- React 19 + Vite + Tailwind v4. TanStack Router uses **code-based** routes in `src/router.tsx`, not file-based routing. TanStack Query for data.
- `src/lib/api.ts` is the fetch wrapper (`ApiError` with `status`, `code`, `details`). Each domain has `src/lib/<domain>.ts` with types, API calls and query hooks.
- Screens live in `src/routes/` (`app/` signed-in, `auth/`, `onboarding/`); shared UI in `src/components/`, primitives in `components/ui`. The `@` alias maps to `src/`.
- The landing page is also the sign-in page. `/auth/login` and `/auth/otp` redirect to `/#sign-in`; there is no separate login screen. Activation is `/auth/activate?token=...`.
- SML and vendor users share most `/app` routes; pages adapt to the role.

## Local safety

- Run the backend with `MAIL_TRANSPORT=console` so mail goes to the log, and `IMAP_POLL_ENABLED=false` so no real mailbox is read.
- `GEO_PROVIDER` is `google`, `stub` or `disabled`; `stub` is the safe default for tests.
- Don't mint auth tokens or impersonate users. Verify through the real sign-in/activation flows.

## Deploy

Pushing a `uat_v*` tag triggers `.github/workflows/uat_deploy.yml`, which SSHes to the UAT host and runs `deploy/uat-deploy.sh`: git fetch/checkout, `docker compose up --build`. API on 3004, SPA on 5174 (Compose project `crossrental-uat`). The container entrypoint runs `prisma migrate deploy` and optionally seeds. There are no automated tests in the workflow.

## End-to-end checks

- The case list is `CrossRental End-to-End Test Plan (1).xlsx` at the repo root. When a case is fixed, update its Status and Remarks columns.
- For browser checks, use the `webapp-testing` skill (Playwright) rather than ad-hoc scripts.
