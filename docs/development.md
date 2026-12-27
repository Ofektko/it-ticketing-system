# Development

Running the project on your own computer, and testing it.

## Run locally

Requirements: Node 20+, Docker.

```bash
npm install
npm run db:start            # local Supabase (+ Mailpit mail trap on :54324) and migrations
cp .env.example .env.local  # paste the keys printed by db:start; SMTP_HOST=127.0.0.1 SMTP_PORT=54325
npm run add-tech -- you@example.com 'StrongPassw0rd!' "Your Name" - manager   # manager, no team
npm run add-tech -- tech@example.com 'StrongPassw0rd!' "Tech Name" field          # technician
npm run dev                 # http://localhost:3000  ·  dashboard: /admin
```

Shortcut for a ready-made local environment with test data:

```bash
npm run db:start
npm run env:local           # writes .env.local from the local stack (mail → Mailpit)
npm run seed                # test logins + handlers + sample tickets (local URL only)
```

`npm run seed` creates `mgr@test.local` (manager), `shared@test.local` (shared technicians login),
`field@test.local` and `desk@test.local` (team technicians), all with the password `Local-test-pass-1`
(override with `SEED_PASSWORD`). It is safe to run again and refuses to run against a non-local database.

To regenerate the README screenshots: `npm run build && npm start`, then `npm run screenshots` in another terminal.
It loads fictional demo tickets ([`scripts/demo/demo-data.sql`](../scripts/demo/demo-data.sql), **replaces all local tickets**),
refuses anything but a local stack, and writes `docs/screenshots/` with Playwright. The pages are translated to English in the
screenshot browser only; the run stops if any Hebrew text is left (add the missing phrase to `scripts/demo/english.json`).

## Tests and CI

| Command | What it checks |
|---|---|
| `npm run typecheck` | Generates Next.js route types, then `tsc` (strict) |
| `npm run lint` | ESLint, zero warnings allowed |
| `npm run test:unit` | Pure logic in `src/lib`: form validation, per-type fields, work-stopping detection, durations, retry rules and space thresholds |
| `npm run test:e2e` | Playwright against the local stack: request form → tracking page → e-mail, staff login and roles, closing/cancelling a ticket, two-way updates (reply → e-mail → answer → clock restarts), the notification bell, RLS (public key, ratings, self-promotion), health and cron endpoints, security headers/CSP, httpOnly cookie, login lockout, fake-image upload, [self-healing](self-healing.md) (e-mail retries, clean-up, backup, form recovery) |

End-to-end tests need the local stack, `npm run env:local`, `npm run seed` and `npm run build`; Playwright starts `npm start` itself.
E-mails are checked in the local Mailpit trap, so no real mail is sent.

GitHub Actions ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)) runs all of it on every push to `main` and every pull request,
with a throwaway Supabase stack built from `supabase/migrations/`. A failed run uploads the Playwright report (traces and screenshots).
[`.github/workflows/security.yml`](../.github/workflows/security.yml) adds free security scanners on every push, PR and weekly:
npm audit + OSV-Scanner (vulnerable packages), gitleaks (secrets in the whole git history), Semgrep OSS (risky code patterns)
and an OWASP ZAP baseline scan of the app running on the runner's local stack. Dependabot opens security-fix PRs. Details in [SECURITY.md](../SECURITY.md).

Server logs are structured (`src/lib/log.ts`): one JSON line per event (`ticket.created`, `mail.failed`, `cron.maintenance`…),
searchable in the Vercel logs, and never containing names, phones, addresses or descriptions.
