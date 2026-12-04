# Formingo

A small, shared **forms platform** for Juris LPO websites. A site sends a form submission to one API. Formingo validates it, defends against spam, stores it in Postgres, emails the right people, and lets named staff read and export it.

It replaces JotForm, which today holds Juris LPO's website enquiries. JurisLPO is the first site; CrossVentura is the second. Onboarding another site is configuration, not code.

> **Status (4 Dec 2026):** built and tested, **not deployed**. The platform works against the live database, and the 43 JotForm submissions are imported and verified. The website does not call it yet. See [`docs/TECHNICAL_DOCUMENT.md`](docs/TECHNICAL_DOCUMENT.md) for exactly what is done, what is not, and why.

## How it works

```
Website ──(server-to-server, secret key)──► POST /api/v1/forms/:formId/submissions
                                              1 site key → site      5 rate limit (site + IP hash)
                                              2 origin allowlist      6 form lookup (scoped to the site)
                                              3 16 KB cap             7 reCAPTCHA, if the form asks for it
                                              4 honeypot              8 schema validation (zod)
                                              9 submission + outbox row in ONE transaction → 201
Outbox worker ─► email to the form's recipients (retries, backoff, dead-letter + alert)
Admin console ─► named readers: list, search, detail, CSV export, every view audited
```

- **Multi-site:** each site has its own keys, allowed origins, forms and recipients. `site_id` comes only from the API key.
- **Safe by default:** row-level security on every table with no policies, hashed API keys, salted IP hashes, no submitted content in logs, an append-only audit log.
- **No extra vendors:** the queue and the rate limiter are Postgres tables. Email is one replaceable function.

## Quick start

Requires Node 20+.

```bash
npm ci
cp .env.example .env        # fill in the values; .env is gitignored
npm test                    # 47 tests against an in-process Postgres, no network needed
npm run typecheck
```

Run the app and apply the schema to your database:

```bash
npm run migrate -- --dry-run   # lists what it would apply
npm run migrate                # applies migrations/*.sql (idempotent) to SUPABASE_DB_URL
npm run create-key -- jurislpo secret   # prints an API key ONCE; only its hash is stored
npm run dev                    # http://localhost:3000
```

> `SUPABASE_DB_URL` must be Supabase's **Session pooler** string (`aws-…pooler.supabase.com`, user `postgres.<project-ref>`). The direct host (`db.<ref>.supabase.co`) is IPv6-only and fails on many networks.

Try it:

```bash
curl -X POST http://localhost:3000/api/v1/forms/contact/submissions \
  -H "content-type: application/json" -H "x-site-key: <your key>" -H "x-client-ip: 203.0.113.7" \
  -d '{"answers":{"full_name":"Test","email":"test@example.com","message":"hello"}}'
```

## API

`POST /api/v1/forms/:formId/submissions` — header `x-site-key`; body `{ "answers": {…}, "submissionToken": "<uuid>", "captchaToken": "…" }`.

| HTTP | Code | |
|---|---|---|
| 201 / 200 | — / `duplicate` | Stored (200 for a repeated `submissionToken`) |
| 400 | `VALIDATION_FAILED` | Field names only, never values |
| 401 | `SITE_KEY_INVALID` | |
| 403 | `ORIGIN_NOT_ALLOWED`, `CAPTCHA_FAILED` | |
| 404 | `FORM_NOT_FOUND` | Also another site's form |
| 413 | `PAYLOAD_TOO_LARGE` | Over 16 KB |
| 429 | `RATE_LIMITED` | 10 per 10 minutes per site and IP |
| 503 | `STORE_UNAVAILABLE` | |

## Configuration

All variables are documented in [`.env.example`](.env.example). Production needs `SUPABASE_DB_URL`, `IP_HASH_SALT`, `RESEND_API_KEY`, `EMAIL_FROM`, `CRON_SECRET`, `ADMIN_USERS` and `ADMIN_SESSION_SECRET`. A form that sets `"captcha": true` also needs a real `RECAPTCHA_SECRET_KEY`.

Admin readers are named per site. Make a password hash with `node scripts/hash-password.mjs "…"` and add `name:site1,site2:<hash>` to `ADMIN_USERS`.

## Rollout switch for a website

The JurisLPO adapter ([`integrations/jurislpo/forms-platform-adapter.patch`](integrations/jurislpo)) adds `FORMS_MODE`:

| Mode | What the website does |
|---|---|
| `email` (default) | Today's behaviour: emails Ritu and Sangam, stores nothing |
| `dual` | Also stores in Formingo; the emails keep going, so nothing is lost if Formingo fails |
| `inhouse` | Stores in Formingo, which sends the notification; a failure is shown to the visitor |

Rolling back is changing one environment variable. Apply the patch to JurisLPO with `git apply` on a branch and open a pull request there.

## Scripts

| Script | Purpose |
|---|---|
| `npm run migrate` | Apply the schema |
| `npm run create-key -- <site> <secret\|publishable>` | Create an API key |
| `scripts/hash-password.mjs` | Hash an admin password |
| `scripts/export-jotform.py` | One-off GET-only export from JotForm, encrypted output |
| `scripts/import-jotform.mjs` | One-off import of that export (dry run by default, idempotent) |
| `scripts/e2e-live.mjs` | Live end-to-end test against a running app and the real database (guarded) |

## Testing

`npm test` runs 47 tests (migration, ingestion, notification worker, admin) against an in-process Postgres. The live end-to-end script needs a running app with email disabled, and an explicit `E2E_CONFIRM=yes`. [`docs/TECHNICAL_DOCUMENT.md` §12](docs/TECHNICAL_DOCUMENT.md) lists every kind of testing, its status, and what each one needs.

## Deploying

Vercel (Pro, because the outbox sweep in `vercel.json` runs hourly; Hobby allows only daily crons) plus a Postgres database. The vendors are proposals pending the CTO's approval. The checklist is in [`docs/TECHNICAL_DOCUMENT.md` §14](docs/TECHNICAL_DOCUMENT.md).

## Repository layout

```
app/                 Next.js route handlers and admin pages
lib/                 ingestion, store, validation, reCAPTCHA, outbox, email, admin
migrations/          SQL schema (idempotent)
scripts/             migrate, keys, import/export, live e2e
tests/               automated tests
integrations/        adapters for the websites that call Formingo
docs/                technical document
```

Not in the repository (gitignored, maintainers' working copy only): `JotForm_Replacement/`, the plan (PDF v1.2 and guide), the four phase files and phase outputs.

## Documents

- [`docs/TECHNICAL_DOCUMENT.md`](docs/TECHNICAL_DOCUMENT.md): architecture, data model, API, security, the four phases and how each was completed, deviations, testing, operations, open decisions.
- `JotForm_Replacement/` (the governing plan, guide, phase files and phase outputs) is **kept out of version control** (see `.gitignore`) and lives only in the maintainers' working copy. The technical document quotes from it; ask a maintainer for the originals.

## Contributing and branches

Work on `dev`. `main` is protected: merges happen only through pull requests approved by the CTO, with CI passing. CI (`.github/workflows/ci.yml`) runs the type check and tests on `main` and `dev`.

Never commit `.env`, exports of submission data, or anything under `forms-export/`. Client data stays out of every repository.

## License

Not yet chosen. This is an internal Juris LPO project; do not assume any open-source licence.
