# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

CrossRental is the Sanghvi Movers (SML) crane cross-rental portal. SML staff take customer enquiries, find cranes from approved vendors, send RFQs, negotiate quotes and award a vendor. Vendors onboard, manage their fleet and quote through the same app.

The repo has two independent npm packages, `backend/` and `frontend/`; the root `package.json` is not a workspace.

## Commands

Backend (`cd backend`):
- `npm run dev`: nodemon + ts-node, port 4000 by default (`PORT`).
- `npx tsc --noEmit -p .`: type-check. This is the main verification step.
- `npm run build` / `npm start`: compile to `dist/` and run it.
- `npm run prisma:migrate` (dev) and `npm run prisma:deploy` (apply). `npm run prisma:generate` after a schema change.
- `npm run seed`: an idempotent seed of reference data, email templates and internal users. Re-run it after adding an email template.
- `npm run doctor`: a read-only check of the local setup (env, DB, seeded users).
- `npm test` (vitest): needs `TEST_DATABASE_URL`, and the config throws without it. Tests live at `src/**/*.test.ts`; run one with `npx vitest run path/to/file.test.ts`. The tests folder is currently deleted on purpose, so don't recreate it unless asked.

Frontend (`cd frontend`):
- `npm run dev`: Vite on port 5173. `/api` is proxied to `VITE_API_PROXY` (default `http://localhost:4000`).
- `npm run lint` (`tsc --noEmit`): type-check. There are known pre-existing errors in `src/lib/reportView.ts` and `src/routes/app/reports.tsx`.
- `npm run build`.

Local safety settings: run the backend with `MAIL_TRANSPORT=console` (mail goes to the log, not SMTP) and `IMAP_POLL_ENABLED=false` so no real email is sent or read. `GEO_PROVIDER` is `google`, `stub` or `disabled`.

Deploy: pushing a `uat_v*` tag runs `.github/workflows/uat_deploy.yml`. That workflow SSHes to the UAT server and runs `deploy/uat-deploy.sh`, which does git pull and `docker compose up --build` (API on 3004, SPA on 5174). There is no CI test run.

## Backend architecture

Express + Prisma 7 (`@prisma/adapter-pg`) on Postgres, with zod validation.
- The Prisma client is generated into `src/generated/prisma`, so import from `../generated/prisma/client` and not `@prisma/client`.
- Requests flow `routes/*.routes.ts` → `controllers/*.controller.ts` (thin, wrapped in `asyncHandler`) → `services/*.service.ts` (all business logic and DB access). Request schemas are in `validation/*Fields.ts` and are applied by `middleware/validate.ts`.
- Errors: throw `AppError` (`middleware/errorHandler.ts`) with a status, a `code` and optional `details` (`{path, message}[]`). Only an `AppError`'s message reaches the client; anything else becomes a generic 500. The frontend branches on `code` and maps `details` paths onto form fields, so the wording and codes are user-facing.
- Auth:
  - JWT via `middleware/auth.ts`, with roles `vendor_user`, `admin_user` and `sales_user`.
  - Role permissions are data in `utils/rbac.ts` (`requireCapability`, `requireInternalUser`).
  - Vendor data isolation goes through `vendorScopeOf(req)` and `requireVendorOwnership`. The backend is the only access gate; the frontend never filters by role.
- `config/env.ts` reads and validates all env at import time.
- Background jobs (`job/scheduler.ts`, `job/registerJobs.ts`) run in-process with node-cron.
- `utils/settings.ts` holds runtime settings stored in the `AppSetting` table.
- Every significant action writes an audit entry via `audit.service.ts`. Outgoing mail is recorded in `EmailLog`.

Core domain flow (see `prisma/schema.prisma`):
- **Vendor onboarding**: invitation → `OnboardingStatus` → approval (`approval.service`). Cranes need approval and a load chart.
- **Enquiry** (customer request) → `EnquiryLineItem`s, one per crane need. Each line has a trail status rolled up into `EnquiryOverallStatus` (`enquiryTrail.service`).
- **Discovery/recommendation** ranks vendor cranes for a line by distance and fit (`discovery`, `recommendation`, `distance`, `route`, `mobilisationCost`).
- **RFQ**: one per line, sent to vendors (`RfqVendorRecipient`).
- **QuoteThread** is the negotiation per RFQ × vendor crane (`thread.service.ts`):
  - Its statuses are `WAITING_FOR_VENDOR`, `WAITING_FOR_SML`, `VENDOR_ACCEPTED`, `AWARDED` and `CLOSED`.
  - Each offer is a versioned `Quotation`.
  - The server computes `allowedActions`, and the UI renders buttons from it. Turn rules, RFQ-open checks and version checks are enforced server-side.
- **Award** (`award.service`, `awardCheck.service`) books the crane (`Reservation`) and closes other threads and lines.
- Inbound vendor replies by email (IMAP) and WhatsApp are parsed into `InboundReply` (`inbound`, `replyParser`, `whatsapp`).

## Frontend architecture

React 19 + Vite + Tailwind v4, with TanStack Router (code-based routes in `src/router.tsx`, not file-based) and TanStack Query.
- `src/lib/api.ts` is the fetch wrapper (`ApiError` with `status`, `code` and `details`). Each domain has a `src/lib/<domain>.ts` with its types, API calls and query hooks.
- Screens are in `src/routes/` (`app/` for signed-in pages, `auth/`, `onboarding/`). Shared UI is in `src/components/`, and primitives are in `components/ui`.
- SML and vendor users share most routes, such as `/app/rfqs/:id`, and the page adapts to the role.
- The `@` alias resolves to `src/`.
- `design.md` is the design system: brand red `#F1221C`, slate chrome, and status badge colours.

## Testing notes

- The end-to-end test plan is `CrossRental End-to-End Test Plan (1).xlsx` at the repo root. When a case is fixed, update its Status and Remarks columns.
- Browser checks use the `webapp-testing` skill (Playwright).
- Don't mint auth tokens or impersonate users to verify something; sign in through the real flows.

---

Behavioral guidelines to reduce common LLM coding mistakes. Merge with project-specific instructions as needed.

**Tradeoff:** These guidelines bias toward caution over speed. For trivial tasks, use judgment.

## 1. Think Before Coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

Before implementing:
- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them - don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

## 2. Simplicity First

**Minimum code that solves the problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

## 3. Surgical Changes

**Touch only what you must. Clean up only your own mess.**

When editing existing code:
- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it - don't delete it.

When your changes create orphans:
- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: Every changed line should trace directly to the user's request.

## 4. Goal-Driven Execution

**Define success criteria. Loop until verified.**

Transform tasks into verifiable goals:
- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix the bug" → "Write a test that reproduces it, then make it pass"
- "Refactor X" → "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:
```
1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]
```

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

---

**These guidelines are working if:** fewer unnecessary changes in diffs, fewer rewrites due to overcomplication, and clarifying questions come before implementation rather than after mistakes.
