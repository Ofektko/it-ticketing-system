# IT Ticketing System

**Report an IT problem from any phone, without logging in. It reaches the right team by itself, and you can follow it until it is fixed.**

[![CI](https://github.com/Ofektko/it-ticketing-system/actions/workflows/ci.yml/badge.svg)](https://github.com/Ofektko/it-ticketing-system/actions/workflows/ci.yml)
[![Security](https://github.com/Ofektko/it-ticketing-system/actions/workflows/security.yml/badge.svg)](https://github.com/Ofektko/it-ticketing-system/actions/workflows/security.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

[Architecture](docs/architecture.md) · [Self-healing](docs/self-healing.md) · [Security](SECURITY.md) · [Deploy your own](docs/deploy.md)

![Report, route, follow: the three steps of the help desk](docs/screenshots/hero.png)

## Why it exists

It replaces a Google Form and a spreadsheet, for an organization of about 600 people with two IT teams.
Three promises shape every decision in the project:

1. **Anyone can report.** No account and no password. A phone is enough.
2. **It finds the right team by itself.** The requester never has to know who handles printers and who handles logins.
3. **It never disappears.** Every request has a private live page that shows its status and the replies from IT.

## How it keeps those promises

| Promise | In the app | Where to look |
|---|---|---|
| Anyone can report | Public form with 15 request types plus "other", optional photo or PDF | [`ticket-form.tsx`](src/app/ticket-form.tsx) |
| The right team | A database trigger routes by request type. Managers change the routing on screen, with no new release | [`init.sql`](supabase/migrations/20261214000000_init.sql) |
| Never disappears | A tracking page that refreshes itself, a reply box, a notification bell for staff, e-mail updates, a rating, and one-click reopen | [`t/[token]`](src/app/t/%5Btoken%5D/page.tsx) |
| Urgent things first | Work-stopping faults are recognised from the requester's own words. Targets count working hours only and pause while IT waits for the requester | [`critical.ts`](src/lib/critical.ts), [`sla.ts`](src/lib/sla.ts) |

## It repairs itself

The system is built to run by itself, with as little hands-on upkeep as possible. It checks its own health and space, and fixes common failures.

A failed e-mail is sent again. A ticket is saved on a second try, and never twice. A form comes back filled in after
the connection drops. At 80% of the space everything is saved to an Excel file, the managers get a link by e-mail and a notice in their bell, and old files make room.
It all happens behind the scenes: managers hear about it only when a person is needed.

What it repairs, and what it cannot: [docs/self-healing.md](docs/self-healing.md).

<details>
<summary><b>More screenshots</b> (fictional demo data)</summary>

| Technician queue | Ticket page |
|---|---|
| ![Technician queue](docs/screenshots/tech-queue.png) | ![Ticket page](docs/screenshots/ticket.png) |

| Analytics for managers | On a phone |
|---|---|
| ![Analytics](docs/screenshots/analytics.png) | ![Request form on a phone](docs/screenshots/request-form-mobile.png) |

</details>

## Run it locally

You need Node 20+ and Docker.

```bash
npm install
npm run db:start      # local database and mail trap
npm run env:local     # writes the local settings file
npm run seed          # test logins and sample tickets
npm run dev           # http://localhost:3000, staff site at /admin
```

The test logins are listed in [docs/development.md](docs/development.md).

## Built with

Next.js 16 · TypeScript · PostgreSQL on Supabase, with row-level security · Tailwind CSS 4 · Playwright · GitHub Actions

## Quality

- 40 unit tests and 46 browser tests run on every push and pull request. They also cover the repairs, such as a failed e-mail and a connection that drops.
- Five security scanners run on every push and weekly: npm audit, OSV-Scanner, gitleaks, Semgrep and OWASP ZAP.
- Row-level security on every table, and anonymous visitors have no database rights at all.

## Limits today

- The interface is in Hebrew, right to left. The screenshots are translated.
- Public holidays are not deducted from response times.
- Built for one organization per installation.

## Next

- [ ] "My requests on this device", so a request without an e-mail address is never lost
- [ ] QR signs that open the form with the location filled in
- [ ] "We already know" notice when several people on one floor report the same fault
- [ ] Staff sign-in with Microsoft Entra ID
- [ ] English interface

## How it was built

I designed the system: the ticket workflow, the roles and permissions, the routing and the security rules.
The database is closed by default, and every push runs 86 automated tests and five security scanners.
Claude Code was my coding assistant, working to those rules.

The decisions, and the reasons behind them, are in [docs/architecture.md](docs/architecture.md).

## License

[MIT](LICENSE) © 2026 Ofek Cohen
