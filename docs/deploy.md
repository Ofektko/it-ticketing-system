# Deploy your own

A setup for trying the project or running a demo.

> **Before using it for a real organization:** Vercel limits its free Hobby plan to personal, non-commercial use,
> and the free Supabase plan has no automatic backups and pauses projects after a week of low activity.
> Check the current terms, and plan for a paid tier or your own servers.

## Steps

1. **Supabase:** create a free project.
   - Apply the schema with `npx supabase link --project-ref <ref>` and then `npx supabase db push`.
   - **Authentication → Sign In / Providers → disable "Allow new users to sign up".**
2. **E-mail:** create a dedicated mailbox, e.g. a new Gmail account. Turn on 2-Step Verification and create an **App Password**.
   Then set `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, `SMTP_SECURE=true`, `SMTP_USER`, `SMTP_PASS` and `MAIL_FROM`.
3. **Vercel:** import the repo and set all variables from `.env.example`, including the `ORG_*` ones and `NEXT_PUBLIC_SITE_URL`.
4. **First manager:** `npm run add-tech -- <email> <password> "<name>" - manager`, run once with production values in `.env.local`. Everything else (more logins, team names, alert mailboxes, routing) is done in the app at `/admin/staff`.

5. **Uptime monitor (recommended):** let a free monitor call `/api/health` every few minutes. It tells you when the site is down, and keeps the [automatic repairs](self-healing.md) running at night.

> Free-tier limits change, so check the providers' current numbers. A personal Gmail account can send a few hundred e-mails a day, which is plenty for a demo.
