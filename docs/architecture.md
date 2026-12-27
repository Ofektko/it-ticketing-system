# Architecture and security design

How the system is built, and why. For reporting a vulnerability and the list of scanners, see [SECURITY.md](../SECURITY.md).

## Tech stack

| Layer | Choice | Why |
|---|---|---|
| App | **Next.js 16** (App Router, Server Components, Server Actions) | One codebase, no separate API server |
| Database | **PostgreSQL** on **Supabase** | Free tier, Row Level Security, auth and private file storage |
| Auth | Supabase Auth (technicians only) | Public sign-up disabled |
| E-mail | **Nodemailer over plain SMTP** | Works with any mailbox (e.g. a Gmail account with an App Password). No vendor lock-in |
| Validation | **Zod** | Every input is validated on the server |
| Styling | Tailwind CSS 4 | |
| Hosting | Vercel (free) + Supabase (free) | **$0/month** |

## Design

```
 Employee (anonymous)                          Technician (logged in)
        │                                              │
        ▼                                              ▼
 Server Action ──(secret key, server-only)──┐   Server Actions (user session → RLS)
   • Zod validation                         │          │
   • honeypot + hashed-IP rate limit        ▼          ▼
   • file type/size check          ┌──────────────────────────────────┐
                                   │ Postgres + RLS                    │
                                   │  trigger: route_ticket()  → team  │
                                   │  trigger: lifecycle timestamps    │
                                   └──────────────────────────────────┘
                                                 │
                                      SMTP ──────┴──► requester / team mailboxes
```

1. **Anonymous intake without an open database.** Every table has RLS enabled and **no policy for the `anon` role**. Even with the public key, nobody can read or write through the REST API. This was verified for every table and for storage.
2. **Defense in depth for staff.** Being logged in is not enough. Policies call `is_staff()` or `is_manager()`, which require an active row in `technicians`. A random authenticated user sees zero rows. The ratings table is readable by managers only.
3. **Business rules live in the database.**
   - Routing is done by a trigger, so no client can file a ticket to the wrong team.
   - `cancel_needs_reason` is a CHECK constraint.
   - `resolved_at`, `closed_at` and `first_response_at` are maintained by triggers, which makes the SLA metrics reliable.
   - SLA targets come in two classes: work-stopping (critical, default 4 working hours) and routine (every other urgency, default 8), stored in `sla_targets` and edited by managers in Settings. The `overdue` computed column compares business-hours age (waiting-for-customer excluded) with the target, so the queue, dashboard tile, daily health alert and analytics all use one rule.
4. **Private tracking links.** Requesters get an unguessable UUID link, not a sequential ID. The public page selects only non-sensitive fields and only public messages.
5. **Data minimization.** Team e-mails carry the request type, location and phone, but never the free-text description or the requester's replies. E-mails only notify and link: the conversation itself happens on the ticket's page. Attachments sit in a private bucket and are opened through 10-minute signed URLs.
6. **E-mail never breaks the workflow.** A send failure is written to the ticket timeline as an internal note, so technicians can follow up by phone, and the message is sent again automatically.
7. **Configuration outside the code.** Organization name and floor list come from `ORG_*` environment variables, so this public repository holds no internal details.
8. **Browser-side hardening.** A nonce-based Content-Security-Policy (only the app's own scripts run, `frame-ancestors 'none'`), HSTS, `nosniff`, `Referrer-Policy` (the secret tracking link never leaks to other sites) and `Permissions-Policy`. The session cookie is `httpOnly` (scripts can't read it) and `Secure` on Vercel.
9. **Abuse limits.** Uploads are checked by their real content (magic bytes), not by the type the browser claims. Failed staff logins are counted per hashed IP (default 10 per 15 minutes) because Supabase's own limit only sees the server's IP. Database grants are least-privilege: `anon` has no table rights at all, not even ones RLS would block.

10. **Self-healing.** Failures that pass by themselves are retried, and what cannot be decided automatically is reported. It works behind the scenes. The retries need no scheduler: one request every two minutes carries them. See [self-healing.md](self-healing.md).

Security scanners and how to report a vulnerability: [SECURITY.md](../SECURITY.md).

Schema: [`supabase/migrations/20261214000000_init.sql`](../supabase/migrations/20261214000000_init.sql)

## Project structure

```
src/
  app/
    page.tsx, ticket-form.tsx, actions.ts   # request form and submit action
    t/[token]/                              # requester tracking page (live refresh), reply box, rating, reopen
    admin/login/                            # technician login
    admin/(dash)/                           # team queues, ticket page, update/transfer/cancel actions
    admin/(dash)/staff/                     # managers: logins, roles, teams, alert mailboxes, routing
    admin/export/route.ts                   # CSV export
    admin/backups/[name]/route.ts           # Excel backup download, managers only
    admin/inbox/route.ts                    # unseen requester messages for the bell, and the space notice for managers
  lib/
    supabase/{server,admin,proxy}.ts        # RLS client, server-only privileged client, session refresh
    auth.ts                                 # data access layer: requireStaff()
    mail.ts, notifications.ts               # SMTP transport, HTML e-mail templates, who gets what
    maintenance.ts, retry.ts, recover.ts    # self-healing: daily and quick repairs, retries, page recovery
    excel-backup.ts, capacity.ts            # automatic Excel backup, space thresholds
    org.ts, constants.ts, validation.ts, rate-limit.ts, log.ts
  proxy.ts                                  # guards /admin/*
supabase/migrations/                        # schema, routing, RLS, triggers, storage
scripts/add-technician.mjs                  # bootstrap the first manager (CLI)
scripts/demo/                               # fictional demo data + README screenshot generator (English)
```
