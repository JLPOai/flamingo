# Formingo — Technical Document

**Shared multi-site forms platform (JotForm replacement) for Juris LPO**

| | |
|---|---|
| Version | 1.0 |
| Date | 4 December 2026 |
| Status | Build complete to the "Phase 2 done, Phase 3 partly done" line. Not deployed. Not in production |
| Prepared for | Sid (developer), Gopal (CTO, decision owner and sole merger), Ritu (CEO, business stakeholder) |
| Governing plan | `JotForm_Replacement/Instructions/JotForm_Replacement_Technical_Plan_v1.2.pdf` ("the PDF"), 30 Nov 2026 |
| Companion files | `JotForm_Replacement/Instructions/JOTFORM_REPLACEMENT_GUIDE_v1.2.md` (rules R1–R10), `JotForm_Replacement/Phases/phase-1.md` … `phase-4.md`, `JotForm_Replacement/Phase_output/*` |

> **About the file references.** The planning folder `JotForm_Replacement/` (the PDF, the guide, the four phase files and the phase outputs such as `export-reconciliation.md` and `build-status.md`) is **gitignored and not published with this repository**. Paths into it in this document refer to the maintainers' working copy. Everything else referenced here is in the repository.

Evidence markers used throughout: ✅ verified by a command, a test or a query · ⚠️ asserted, assumed or judgement · ❓ not determined · ⛔ not done.

---

## 1. Purpose and scope

JotForm currently holds and mails Juris LPO's website enquiries. The PDF proposes replacing it with **one small service that any Juris LPO website can use**: it receives a form submission, validates it, defends against spam, stores it, emails the right people, and lets named staff read and export it. JurisLPO is the first site; CrossVentura is the named second site.

This document records what was built to do that, how each phase of the plan was completed, what was tested, where the build **departs from the plan** and why, and what remains.

**In scope (built):** the platform service, its database schema, the JurisLPO adapter (as a patch), the history migration from JotForm, the admin console, and the test suites.
**Out of scope / not built yet:** deployment, the real email sender and recipients, the visitor autoresponder, the consent line, backups, the runbook, and the parallel run. See §10 and §14.

## 2. Authority and how this document was derived

Per `initial.txt`: the Technical Plan v1.2 PDF is the primary source and all platform guidance derives from it; `JotForm_Replacement/Phases` holds the execution phases. Where this document and the PDF disagree, §11 says so and says why. Where the account data or the code disagree with the PDF, the guide's rule applies: **the evidence wins**.

## 3. Background and a correction to the plan

### 3.1 What JotForm did (✅ account API, read GET-only on 30 Nov 2026)
One form (`253615071594055`, five optional fields: name, email, phone, country, message) stored 43 submissions, emailed two addresses (one is `contact@jurislpo.com`), and sent the visitor an autoresponder. The account is on a GOLD plan. No webhooks, integrations or reports exist. CrossVentura (7 submissions) and a popup form (3) also hold data.

### 3.2 JotForm had already been removed from the live route (✅ git history)
`app/api/contact/route.ts` on `main` **no longer calls JotForm**. Pull request #122 (`b0cbf36`, 27 Nov 2026, WO-FORMS-01) replaced the relay with an email to Ritu and Sangam through the site's Resend sender. On 28 Nov the reCAPTCHA key was rotated (owner: Gopal, old key deleted), the committed secret was removed, and the server began verifying the token. This matches the last JotForm submission being dated 26 Nov.

Consequences, all reflected in this build:

1. Since 27 Nov, enquiries exist **only in two inboxes**. Nothing is stored. The platform's job is to store enquiries from now on. Enquiries received between 27 Nov and cutover cannot come from the JotForm export.
2. The rollout switch is not "JotForm vs platform" but "today's email path vs platform" (§4.4).
3. Cancelling JotForm needs only the verified export (done) and Gopal's approval. It is no longer on the live path.
4. The PDF, the guide and `replacement_findings.md` describe the 20 Nov relay and are stale on these points. `Phase_output/build-status.md` records the correction.

## 4. Architecture

### 4.1 Components

```
 Visitor ──► JurisLPO website (Next.js, Vercel)
              │  /api/contact  (verifies reCAPTCHA itself, validates, then by FORMS_MODE:)
              │     email    → emails Ritu + Sangam (today)
              │     dual     → store in platform AND email
              │     inhouse  → store in platform; platform notifies
              ▼  server-to-server, secret key, x-client-ip
 ┌──────────────────────────── Formingo platform (Next.js route handlers, Vercel) ───────────────────────────┐
 │  POST /api/v1/forms/:formId/submissions   ingestion pipeline (§6)                                         │
 │  GET  /api/cron/outbox                    scheduled sweep that retries notifications                      │
 │  /admin, /api/admin/*                     staff console: list, search, detail, CSV export, audit          │
 └──────────────┬──────────────────────────────────────────────────────────┬────────────────────────────────┘
                ▼                                                          ▼
   Postgres (Supabase), schema `forms`                          Email provider (Resend, proposed)
   sites · api_keys · forms · form_versions · submissions ·     one function: lib/email.ts
   outbox_events · rate_limits · audit_log   (RLS on, no policies)
```

### 4.2 Technology
Next.js 15 App Router route handlers (Node runtime), TypeScript, `zod` for validation, `postgres` for the database driver, Vitest with PGlite (in-process Postgres) for tests. No Redis, no queue vendor: the outbox and the rate limiter live in Postgres, as the PDF specifies.

### 4.3 Code layout

| Path | Responsibility |
|---|---|
| `migrations/0001_forms_platform.sql` | Schema, RLS, immutability triggers, seed (idempotent) |
| `lib/ingest.ts` | The ingestion pipeline and the error contract (pure, dependency-injected) |
| `lib/store.ts` | Database operations behind a `Store` interface |
| `lib/formschema.ts` | Compiles a stored form schema into a zod validator |
| `lib/recaptcha.ts` | Google `siteverify`, fails closed, test secret outside production only |
| `lib/outbox.ts`, `lib/email.ts` | Notification worker: claim, send, retry with backoff and jitter, dead-letter, alert |
| `lib/admin/*` | Named-reader auth, signed sessions, list/search/detail/export queries, audit |
| `app/api/v1/forms/[formId]/submissions/route.ts` | The ingestion endpoint |
| `app/api/cron/outbox/route.ts` | The sweep |
| `app/admin/**`, `app/api/admin/**` | Console pages, login, logout, export |
| `scripts/*` | `migrate`, `create-key`, `hash-password`, `import-jotform`, `export-jotform.py`, `e2e-live` |
| `tests/*` | 47 automated tests |
| `integrations/jurislpo/forms-platform-adapter.patch` | The JurisLPO adapter, as a patch against `origin/main` |
| `JotForm_Replacement/` | The plan, guide, phase files and phase outputs |

### 4.4 The rollout switch, `FORMS_MODE` (in the JurisLPO adapter)

| Mode | Behaviour | Failure behaviour |
|---|---|---|
| `email` (default; also any unknown value, including the old `jotform`) | Today: emails Ritu and Sangam, stores nothing | unchanged |
| `dual` | Also stores in the platform; the emails still go | A platform failure is logged by code only; the emails and the visitor's success are unaffected, so **nothing is lost** |
| `inhouse` | Stores in the platform; the platform sends the notification; the site sends no email | A platform failure is shown to the visitor (503). Nothing is emailed |

Rolling back is changing one environment variable. In `dual`, platform notifications can be redirected to Sid with `NOTIFY_OVERRIDE_TO`, so the real recipients never get duplicates.

## 5. Data model

All tables are in the `forms` schema, so they cannot collide with other tables in a shared Supabase project.

| Table | Purpose and key constraints |
|---|---|
| `sites` | Tenants. `allowed_origins text[]` for browser keys, `is_active` |
| `api_keys` | `key_hash` only (SHA-256), `type` is `secret` (server callers) or `publishable` (origin-locked), `revoked_at` |
| `forms` | One per form, `site_id`, `current_version`, `recipients text[]` **per form** (Q24) |
| `form_versions` | `(form_id, version)` primary key, `schema jsonb`. **Immutable** (trigger). An edit is a new row |
| `submissions` | `answers jsonb` with a GIN index, `metadata jsonb`, unique `submission_token`, unique `(source, external_id)`, `deleted_at` for soft delete, foreign key to the exact form version |
| `outbox_events` | `PENDING → SENT / DEAD`, `attempts`, `next_attempt_at`, `last_error_code` |
| `rate_limits` | Fixed-window counter per `(site_id, ip_hash, window_start)` |
| `audit_log` | Append-only (trigger): actor, `view | export | delete`, target, time |

**Isolation:** RLS is enabled **and forced** on all eight tables and no policies exist, so the browser roles (`anon`, `authenticated`) are denied; `revoke all` is applied to both. Only server code with the database credential reads or writes. ✅ verified on the live database (§12.4).

**Seed:** site `jurislpo` (active), `crossventura` (inactive), form `contact` v1 with six optional fields (`full_name`, `email`, `phone`, `country`, `message`, `page_url`) and `captcha: false` (see §7.2).

## 6. API contract

`POST /api/v1/forms/:formId/submissions`

| Item | Value |
|---|---|
| Auth header | `x-site-key: <secret or publishable key>` |
| Visitor IP | `x-client-ip` (forwarded by the calling server; hashed with a salt, never stored raw) |
| Body (≤ 16 KB) | `{ "answers": { ... }, "submissionToken": "<uuid>", "captchaToken": "...", "website_hp": "" }` |

**Pipeline order:** (1) key → site, (2) origin allowlist for publishable keys, (3) 16 KB cap, (4) honeypot, (5) rate limit per site + IP hash, (6) form lookup scoped to the key's site, (7) reCAPTCHA `siteverify` if the form requires it, (8) schema validation, (9) **one transaction** inserting the submission and its outbox row. The commit is the success signal.

| HTTP | Code | Meaning |
|---|---|---|
| 201 / 200 | — / duplicate | Stored. 200 with `"duplicate": true` for a repeated `submissionToken` (same id) |
| 400 | `VALIDATION_FAILED` | Field **names** only, never values |
| 401 | `SITE_KEY_INVALID` | Missing, unknown or revoked key |
| 403 | `ORIGIN_NOT_ALLOWED` / `CAPTCHA_FAILED` | |
| 404 | `FORM_NOT_FOUND` | Also returned for another site's form (tenant isolation) |
| 413 | `PAYLOAD_TOO_LARGE` | |
| 429 | `RATE_LIMITED` | 10 requests per 10 minutes per site + IP (⚠️ my choice, not approved) |
| 503 | `STORE_UNAVAILABLE` | Database failure; no PII in the operator log |

A filled honeypot returns 201 with `"id": null` and stores nothing.

## 7. Security design

1. **Keys:** stored hashed, shown once at creation (`scripts/create-key.mjs`). `site_id` comes **only** from the key, never from the body (tested).
2. **reCAPTCHA is single-use, so it is verified once.** Google tokens can be checked only once. The JurisLPO site already verifies the visitor's token itself, so a second check in the platform would always fail. The platform therefore trusts the site's secret key, and the contact form's schema sets `"captcha": false`. A form reached directly from a browser (publishable key) sets `"captcha": true`, and the platform verifies. Outside production an unset secret falls back to Google's public test secret; **in production an unset secret refuses every submission** rather than skipping the check.
3. **No PII in logs:** operator logs carry event names, codes and ids only. Alert emails carry ids and codes, never content. Tested, and the server log from the live run contained no submitted names or emails (see §12.5 for one exception to watch).
4. **IP privacy:** only a salted SHA-256 of the IP is stored. Tested against the live database.
5. **Admin console:** named readers per site (`ADMIN_USERS`, scrypt hashes), HMAC-signed session cookie (`HttpOnly`, `SameSite=Strict`, `Secure` in production, 8-hour expiry), login throttled to 10 attempts per 10 minutes per IP, constant-time comparison including for unknown users. A reader only ever sees the sites they are named on; the site list comes from the session, never the request.
6. **Audit:** every list, search, detail view and export is written to the append-only `audit_log`. The search text is not stored.
7. **CSV export:** cells beginning `= + - @` are prefixed to defeat spreadsheet formula injection.
8. **Export files:** the JotForm export is encrypted with Windows DPAPI, written outside every repository (`⚠️` readable only by the Windows user who made it; a second-reader scheme is open).

## 8. Notification worker

`processOutbox` claims due `PENDING` rows with `FOR UPDATE SKIP LOCKED` (safe to run concurrently), sends plain-text email to the form's recipients (or `NOTIFY_OVERRIDE_TO`), and records the outcome. A provider failure retries with exponential backoff (30 s, 60 s, 120 s … capped at 1 h) with ±25% jitter. After five attempts the row goes `DEAD` and an alert goes to `ALERT_EMAIL_TO`. A form with **no recipients is dead-lettered immediately**, because that will not fix itself. It runs right after a 201 (`after()`) and on an hourly sweep. Imported rows create no outbox row, so history import emails nobody.

⚠️ The alert goes through the same email provider, so a provider outage hides its own alert. The PDF's Definition of Done wants a channel independent of the platform; that is not yet met (§14).

## 9. Admin console

`/admin/login`, `/admin` (list with site filter, search, pagination of 25), `/admin/submissions/:id`, `/api/admin/export?site=…` (CSV), `/api/admin/logout`. Server-rendered, no client JavaScript required.

## 10. Phase-by-phase delivery record

The four phases are those of `JotForm_Replacement/Phases/` (PDF Figure 8). Dates are the PDF's; "Done" dates are when the work was evidenced.

### Phase 1 — Gate and safety net (planned D1–D2, G1 by D5) — 🟡 mostly done

| # | Task (from `phase-1.md`) | Status | How it was completed / why not |
|---|---|---|---|
| 1.1 | Read the JotForm account, GET only | ✅ 30 Nov | `/user`, `/user/usage`, `/user/forms`, and for the coded form `/questions`, `/properties`, `/webhooks`, `/reports`, `/submissions?limit=1`. Findings in §3.1 |
| 1.2 | Gate G1: database, email provider, region, name, domain, cost | ⛔ not recorded by Gopal | Work proceeded on `dev` without it, as the PDF allows. The shared Supabase project is **in use** on the developer's instruction (§11); Gopal has not confirmed (D-1). **Nothing was bought** |
| 1.3 | Account owner, billing contact, renewal date | ⛔ open | Q3, Q28. Gopal |
| 1.4 | Check whether the JotForm API key is read-only | ⛔ not checked | Needs the JotForm settings page (Q29). Only GET calls were ever made |
| 1.5 | Export all in-scope submissions, encrypted, outside every repository, SHA-256 each | ✅ 2 Dec | `scripts/export-jotform.py`: 43 rows to JSON and CSV, DPAPI-encrypted in `C:\Users\dell\forms-export\` (not in this repo). Hashes in `Phase_output/export-reconciliation.md` |
| 1.6 | Exported rows equal the account count | ✅ | 43 = 43, all `ACTIVE`, no duplicate ids |
| 1.7 | Record the notification and autoresponder email bodies | ⛔ not done | Bodies were never read. Template parity with today's email is unverified |
| 1.8 | Platform repo with protected `main`; Vercel and database projects after G1 | 🟡 | Repo created locally with `main` and `dev`. **No Vercel project; no new database project**; branch protection is a GitHub setting not yet applied |
| 1.9 | Bring JurisLPO `dev` level with `main` | ✅ locally | `dev` fast-forwarded to `origin/main`; **not pushed** (origin `dev` is still 59 behind) |
| 1.10 | Sanity query for hidden JotForm links (Q15) | ⛔ not done | |

**Exit criteria:** G1 recorded ⛔; export count matches ✅; key permission and renewal date known ⛔.

### Phase 2 — Platform build (planned D3–D9, on `dev`) — ✅ built and tested; ⛔ not deployed

| Day | Planned work | Status | How completed and evidence |
|---|---|---|---|
| D3 | Tables, indexes, RLS, seed sites and schema, schema→zod | ✅ | `migrations/0001_forms_platform.sql` (idempotent), `lib/formschema.ts`. Migration tests: re-runnable, seeds, RLS forced on 8 tables, anon/authenticated denied, immutability triggers, import idempotency. **Applied to the live project 4 Dec** and verified (§12.4) |
| D4 | Ingestion API, hashed site keys, origin allowlist, idempotency, 16 KB cap, error contract | ✅ | `lib/ingest.ts`, route handler. 21 ingestion tests plus 34 live HTTP checks |
| D5 | reCAPTCHA verify, honeypot, DB rate limit, cross-site isolation tests | ✅ | `lib/recaptcha.ts`, `rate_limits`. Tenant-isolation and `site_id`-from-key tests pass. ⚠️ The PDF wants these **in CI**; a GitHub Actions workflow is included (`.github/workflows/ci.yml`) but has not yet run on GitHub |
| D6 | Outbox worker, retries, DEAD alerts, email template matching today's, autoresponder if D-10 keeps it | 🟡 | Worker, retry, backoff, DEAD, alert: ✅ (9 tests, live dead-letter check). Template parity ⛔ (task 1.7). Autoresponder ⛔ not built (D-10 open) |
| D7 | JurisLPO adapter, `FORMS_MODE`, labels and errors, production in dual mode | 🟡 | Adapter ✅ as a patch (`integrations/jurislpo/`), 54 JurisLPO contact tests pass, patch applies cleanly to `origin/main`. **Not merged into JurisLPO, not deployed, not in dual mode.** Form labels (accessibility gap 10) ⛔ not done |
| D8 | Admin console behind staff login | ✅ | `app/admin/**`, `lib/admin/*`. 12 admin tests plus the live HTTP checks. ⛔ No real reader accounts created yet |
| D9 | CSV export and audit log | ✅ | `exportCsv`, `audit_log`. Verified live, including formula-safety |

**Exit (M2: every JurisLPO submission stored in the platform and mirrored):** ⛔ not met. The platform is built and works against the live database, but the website does not yet call it.

### Phase 3 — Migrate and verify (planned D7–D12) — 🟡 history migrated; parallel run not started

| Planned work | Status | How completed / why not |
|---|---|---|
| Import history (field mapping, `source = jotform_import`, idempotent on `external_id`, no notifications, accept empty values) | ✅ 4 Dec | `scripts/import-jotform.mjs`. **43 inserted, 43 in the database.** Mapping `q7_name→full_name`, `q4_email→email`, `q5_phoneNumber→phone`, `q8_country→country`, `q6_message→message`. Re-run inserts 0. Outbox stays at 0 |
| M3: imported = exported; 10 records spot-checked | ✅ exceeded | Compared **all 43 rows, 215 fields, 0 mismatches** (no values printed) |
| Failure-mode tests (database down, email provider down, JotForm down, double submit, flood, bad key) | 🟡 | Double submit ✅ live, flood ✅ live, bad key ✅ live, database failure ✅ unit, email retry/dead-letter ✅ unit and live (dead-letter). Not run against a real deployment: database down, provider down. JotForm down is moot (§3.2) |
| Parallel run in dual mode, daily scripted submissions, daily reconciliation | ⛔ | Needs the adapter deployed |
| Runbook, onboarding guide for a second site, policy draft | ⛔ | Onboarding steps are in §14.3; a runbook is not written |
| M4 Go/No-Go with Gopal | ⛔ | |

### Phase 4 — Cutover and close (planned D13–D15) — ⛔ not started

Switch to `inhouse`, set recipients (D-8), final export and re-import (not needed for JotForm late rows, §3.2), decommission PR, revoke the JotForm API key, update the privacy policy, record vendors and costs in `CONSTRAINTS-LOCAL.md`, Gopal approves cancelling JotForm. None has been started; most depend on Phase 3 and on Gopal's decisions.

### Definition of done (PDF §8) — status

| Item | Status |
|---|---|
| Same five fields and success behaviour on Contact page and popup | ⛔ adapter not deployed |
| Named recipients receive full details and confirm parity | ⛔ |
| Autoresponder decision recorded and implemented | ⛔ |
| Named readers can view, search, export | 🟡 built and tested; no real accounts |
| Second site onboardable by configuration only, documented | 🟡 true by design (§14.3); not yet exercised |
| Cross-site isolation tests pass in CI | 🟡 tests pass locally; workflow not yet run on GitHub |
| 100% history exported, checksummed, imported, reconciled | ✅ (JurisLPO form only; CrossVentura and popup scope open, Q33) |
| Retention rule configured | ⛔ 24 months proposed (D-5); no delete job built |
| RLS on all tables; keys hashed; reCAPTCHA verified server-side; old secret revoked | ✅ RLS, ✅ hashed keys, ✅ server-side verification; ✅ old key rotated and deleted 28 Nov (§3.2) |
| No field content in any log | ✅ tested; one URL-logging caveat (§12.5) |
| Privacy policy and DPA updated; consent line live | ⛔ |
| JotForm API key revoked after decommission | ⛔ |
| Failed writes and DEAD alerts alert Sid through an independent channel | 🟡 alert exists; channel not independent |
| Backups with one tested restore; runbook | ⛔ |
| All code merged `dev`→`main` by PRs approved by Gopal | 🟡 merged locally in this repo (§13); not pushed or reviewed |
| Parallel run with zero discrepancies; final export | ⛔ / ✅ export done |
| Gopal approves cancelling JotForm | ⛔ |

## 11. Deviations from the plan, and why

| # | PDF / plan said | Built | Reason |
|---|---|---|---|
| 1 | Rollout `jotform → dual → inhouse` against JotForm | `email → dual → inhouse` against the existing email path | JotForm left the live route on 27 Nov (§3.2) |
| 2 | Dedicated Supabase project on Pro (D-1) | The **existing** JurisLPO Supabase project, in its own `forms` schema | Developer's instruction (4 Dec). ⚠️ Gopal has not confirmed. Plan and region of that project are unrecorded (`CONSTRAINTS-LOCAL.md`). Moving to a dedicated project later is a dump and restore of one schema |
| 3 | Platform verifies reCAPTCHA for every form | `captcha` is a per-form flag; the JurisLPO contact form sets it `false` | Google tokens are single-use and the site already verifies (§7.2) |
| 4 | Contact form has five fields | Six: adds optional `page_url` | The current email includes the page, so dropping it would lose information |
| 5 | Separate repo, separate platform | Own repo (this one). The adapter is delivered as a patch, not merged into JurisLPO | JurisLPO changes need Gopal's PR |
| 6 | Hourly sweep | `vercel.json` schedules it hourly | ⚠️ Vercel **Hobby** plans allow only daily crons; an hourly schedule needs Pro. The PDF flags this under G1. On Hobby, change the schedule to daily |
| 7 | Spot-check 10 records | Compared all 43 | Cheap and stronger |
| 8 | Test with a staging environment | Tests ran against the shared project with throwaway rows | No second database exists. A separate test database is recommended (§12.6) |

## 12. Testing

### 12.1 Strategy
Three layers: **unit and integration** tests with an in-process Postgres (fast, no network, run in CI); a **live end-to-end** script over real HTTP against a running app and the real database (guarded and self-cleaning); and **manual or environment-dependent** tests that need deployment, email, a browser or paid services (listed in §12.6).

### 12.2 Automated results (4 Dec 2026)

| Suite | Result |
|---|---|
| Platform (`npm test`): migration 5, ingestion 21, outbox 9, admin 12 | ✅ 47 / 47. `tsc --noEmit` clean |
| JurisLPO adapter (`app/api/contact`): existing route tests + `route.platform.test.ts` | ✅ 54 / 54. `tsc` and `eslint` clean |

### 12.3 Live end-to-end (`scripts/e2e-live.mjs`) — ✅ 34 / 34
Real HTTP to the real app and database with a throwaway key and fake data. Covered: all error codes, honeypot, double-tap idempotency, per-IP rate limit, stored-row correctness, IP never stored raw, outbox created in the same transaction and dead-lettered with no email sent, cron endpoint auth, admin login (wrong, right, cookie flags), list, search, detail, 404s, CSV export, site scoping, and audit entries. The script deletes everything it created. The append-only `audit_log` keeps the rows those runs wrote (13 in total on the live database) by design.

### 12.4 Database verification (live)
8 tables, RLS enabled and forced on all, no grants to `anon`/`authenticated`, both immutability triggers present, seed present, 43 imported rows all JSON objects.

### 12.5 Defects found, and one watch item
- **D1 (fixed): JSON double-encoding.** Through the `postgres` driver, `answers` and `metadata` were stored as JSON **strings**, which would have blanked names in the admin list and broken field queries. The in-process test database hid it. Fixed by sending JSON as text and casting in SQL (`$n::text::jsonb`), with a regression test; verified live.
- **D2 (fixed): test runner crashed under memory pressure** (1.4 GB free). The suite now runs files one at a time.
- **Watch: search terms appear in the URL.** The admin search is a GET (`?q=…`), so a staff search for an email address would be written to request logs. Submitted content was not in the logs. Moving search to POST would remove it. ⛔ not yet done.

### 12.6 What each kind of testing needs

| Test | Status | Required |
|---|---|---|
| Unit and integration | ✅ | `npm test` |
| Live end-to-end | ✅ | `SUPABASE_DB_URL`, app running with email disabled, `E2E_CONFIRM=yes` |
| **Email delivery** | ⛔ | A Resend key, a verified sender domain, a real test inbox, recipients on the form; then check spam and SPF/DKIM/DMARC |
| **Real reCAPTCHA** | ⛔ | A real key pair registered for the domain, and a browser (Google's test keys only auto-pass) |
| **Site → platform (dual)** | ⛔ | The platform deployed (a Vercel project, Gopal's cost decision); `FORMS_PLATFORM_URL`, `FORMS_SITE_KEY`, `FORMS_MODE=dual` in JurisLPO Preview |
| Browser/UI | ⛔ | A preview deployment; contact form, popup and admin at phone width |
| Security | 🟡 | The Supabase anon key, to confirm the `forms` schema is not exposed through the REST API |
| Failure modes on a real deployment | 🟡 | Database down and provider down, run against a deployment |
| Concurrency and load | ⛔ | An agreed target; two simultaneous identical submissions have not been tested |
| Backup and restore | ⛔ | A paid Supabase plan (Gopal), one real restore |
| Parallel run and reconciliation | ⛔ | Dual mode live, daily synthetic submissions, a script comparing inbox emails with stored rows |
| Separate test database | recommended | A second project or a Supabase branch (cost: Gopal) |

## 13. Repository and branching
This repository was prepared on 4 Dec 2026. `dev` is the working branch; `main` is where `dev` is merged. Per the PDF, `main` is protected, merges happen only through pull requests approved by Gopal, and CI must pass. The first push to the empty remote (`https://github.com/Siddharth1202Kori/formingo`) is a one-off exception; after it, enable branch protection on `main`. A CI workflow runs the type check and the test suite on `main` and `dev`.

## 14. Operations

### 14.1 Environment variables
See `.env.example`. Required in production: `SUPABASE_DB_URL` (use the **Session pooler** string; the direct host is IPv6-only), `IP_HASH_SALT`, `RESEND_API_KEY`, `EMAIL_FROM`, `CRON_SECRET`, `ADMIN_USERS`, `ADMIN_SESSION_SECRET`, and a real `RECAPTCHA_SECRET_KEY` for any `captcha: true` form. `ALERT_EMAIL_TO` for dead-letter alerts; `NOTIFY_OVERRIDE_TO` during dual mode.

### 14.2 Deploy checklist (after Gopal's G1 decisions)
1. Create the Vercel project from this repo (Pro, for the hourly cron). 2. Set the variables. 3. `npm run migrate`. 4. `npm run create-key -- jurislpo secret` and store the key. 5. Set the contact form's recipients and the site's `allowed_origins`. 6. In JurisLPO's Preview environment set `FORMS_PLATFORM_URL`, `FORMS_SITE_KEY`, `FORMS_MODE=dual`, apply the adapter patch, and test. 7. Create reader accounts (`scripts/hash-password.mjs`).

### 14.3 Onboarding a second site (by configuration)
Insert a `sites` row (set `allowed_origins`, `is_active`), a `forms` row with recipients, a `form_versions` row with the schema, and create a key with `create-key`. No code change.

### 14.4 Known operational caveats
Rotate any credential that has ever appeared in a log, terminal or chat transcript, and verify the rotation by connecting with the new value. `next build` was not run on the development machine because Windows Application Control blocks a native build tool; the first full build will be on Vercel. `rollup` is replaced by its WebAssembly build through an npm override in `package.json`.

## 15. Risk register status (PDF §7, abridged)

| ID | Status |
|---|---|
| RSK-01 G1 late | Open: G1 not recorded. Mitigated: build proceeded on `dev` |
| RSK-03 data lost when the JotForm plan ends | **Mitigated**: verified export (43/43) imported and reconciled |
| RSK-04 recipients miss emails | Open: no real email sent yet |
| RSK-05 cross-site visibility | Mitigated: RLS, key-derived `site_id`, isolation tests |
| RSK-06 enquiries lost at cutover | Open: dual mode not yet live. **Currently enquiries are only in two inboxes** |
| RSK-07 free-tier or wrong-region database | Open: the plan and region of the shared project are unrecorded |
| RSK-08 untested change reaches production | Mitigated: tests plus CI workflow; branch protection to be enabled |
| RSK-12 JotForm renewal before 18 Dec | Open: renewal date unknown. Lower impact now that JotForm is off the live path |
| RSK-14 JotForm key may write | Open: only GET calls were made; permission not checked |
| RSK-15 autoresponder lost | Moot for the live site (JotForm's autoresponder stopped on 27 Nov); decision D-10 still open |

## 16. Open decisions and next steps

Decisions for Gopal: D-1 database (confirm the shared project or move to a dedicated one), D-2 email provider and cost, D-3 region and processor position, D-4 name, domain, repository, D-5 retention and named readers, D-6 hardening scope, D-7 JotForm renewal and account, D-8 recipients, D-9 consent line, D-10 autoresponder, D-11 CrossVentura and popup history (10 rows), D-12 account owner.

Next engineering steps, in order: (1) push this repo and protect `main`; (2) open the JurisLPO adapter PR; (3) deploy to Vercel Preview with a separate test database; (4) set recipients and run the real email test; (5) real-widget reCAPTCHA test; (6) dual mode with daily synthetic submissions and a reconciliation script; (7) move admin search to POST, add form labels, write the runbook; (8) Go/No-Go, `inhouse`, decommission, and cancel JotForm last.

## Appendix A — Commands

```
npm ci                      # install
npm test                    # 47 tests, in-process Postgres, no network
npm run typecheck
npm run migrate             # apply migrations/*.sql to SUPABASE_DB_URL (idempotent); --dry-run lists them
npm run create-key -- jurislpo secret
node scripts/hash-password.mjs "a password of 12+ characters"
python -I scripts/export-jotform.py .env <form_id> <out_dir>      # GET-only; encrypted output
node scripts/import-jotform.mjs <export.json.dpapi> [--apply]     # dry run by default
E2E_CONFIRM=yes E2E_ADMIN_PASSWORD=… node scripts/e2e-live.mjs
```

## Appendix B — Evidence index

| Claim | Where |
|---|---|
| Export counts and hashes | `JotForm_Replacement/Phase_output/export-reconciliation.md` |
| JotForm removed from the live route | JurisLPO `git log -- app/api/contact/route.ts`, commit `b0cbf36` |
| Corrections to earlier documents | `JotForm_Replacement/Phase_output/build-status.md` |
| Plan, rules, risks, decisions | `JotForm_Replacement/Instructions/*`, `JotForm_Replacement/Phases/*` |
| Adapter | `integrations/jurislpo/forms-platform-adapter.patch` |
