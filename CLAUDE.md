@AGENTS.md

# IT Ticketing System: working guide for AI assistants

A help desk with a public request form (no login) and a staff site at `/admin`.
Judge every change by three promises: anyone can report, it finds the right team by itself, it never disappears.

## Never commit
- Anything that identifies a real organization: names, buildings, floors, phone numbers, mailboxes, network names. These live in `ORG_*` environment variables or in the database.
- Personal data, exports and secrets. Demo data must be fictional.

## Language
- Repository text is in English. The app interface is in Hebrew (RTL), and so are the tests that check it.
- After changing a UI text, update `scripts/demo/english.json`. The screenshot script fails if Hebrew is left in a picture.

## Stack
- Next.js 16 (App Router, Server Actions). Read `node_modules/next/dist/docs/` before using its APIs.
- Supabase: Postgres with row-level security (`is_staff()`, `is_manager()`), Auth, private storage bucket.
- Tailwind 4, Playwright, SMTP through nodemailer.

## Where things are
- Request form: `src/app/ticket-form.tsx`, `src/app/actions.ts`. Extra fields per type: `src/lib/details.ts`. Work-stopping detection: `src/lib/critical.ts`.
- Requester tracking page: `src/app/t/[token]/`.
- Staff site: `src/app/admin/(dash)/`. Users, teams and routing: `src/app/admin/(dash)/staff/`.
- E-mail: `src/lib/mail.ts` (templates), `src/lib/notifications.ts` (who gets what).
- Response targets: `src/lib/sla.ts` for the interface, `overdue()` and `sla_target()` in the database. Both must follow the same rule.
- Self-healing: `src/lib/maintenance.ts` (daily and quick repairs), `src/lib/retry.ts`, `src/lib/recover.ts` (browser), `src/lib/excel-backup.ts`. A new automatic repair is recorded with `recordRepair()` and described in `docs/self-healing.md`.
- Security headers: `src/lib/security-headers.ts`, `src/proxy.ts`. Inline scripts need the request's nonce.

## Rules already decided
- A ticket cannot be resolved or cancelled without a handler.
- Ratings and analytics are for managers only.
- New tables: enable row-level security and grant explicitly. `anon` gets nothing.
- Never run active security scans against a live site. Scans run on the local stack.

## Before opening a pull request
1. `npm run typecheck`, `npm run lint`, `npm run test:unit`.
2. `npm run build`, then `npm run test:e2e` against the local stack.
3. Database changes go in a new file in `supabase/migrations/`.
4. Server logs carry ids and event names only, never personal data.
