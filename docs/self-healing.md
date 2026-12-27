# Self-healing

What the system repairs by itself, how, and where its limits are.

The rule behind it: a failure that passes by itself (a mail server that is down, a slow database, a dropped
connection) should not need a person, and should not lose anything. A failure that a person has to decide on is
reported once, clearly, and never "fixed" by guessing.

## What it repairs

| Failure | What happens by itself | Code |
|---|---|---|
| An e-mail could not be sent | The message is kept and sent again after about 2 minutes, 10 minutes, 1 hour, 4 hours, 12 hours and then once a day: eight tries over almost three days. The ticket's history shows the failure and the later success. An address the receiving server refuses for good is not tried again | [`notifications.ts`](../src/lib/notifications.ts) |
| The database does not answer while a ticket is being saved | The save is tried again for a few seconds. One id per request makes sure that a lost answer or a double click never opens two tickets | [`actions.ts`](../src/app/actions.ts), [`retry.ts`](../src/lib/retry.ts) |
| The attached file cannot be stored | One more try, then the ticket is saved without the file. The requester and the team are both told. A workstation move still needs its file, because the file is the approval | [`actions.ts`](../src/app/actions.ts) |
| The connection drops while the form is being sent | The page recovers and the form comes back filled in. Only the attachment has to be chosen again | [`recover.ts`](../src/lib/recover.ts) |
| A page crashes, or stayed open while a new version was released | It tries again by itself, then reloads. After two tries it stops and shows a button, so it can never loop | [`recover.ts`](../src/lib/recover.ts) |
| The requester answered, but the ticket stayed "waiting" | The ticket goes back to "in progress" and its clock runs again | [`maintenance.ts`](../src/lib/maintenance.ts) |
| The daily maintenance did not run | The next request after 26 hours runs it. If one step fails, the others still run, and the job is tried again after about an hour | [`maintenance.ts`](../src/lib/maintenance.ts) |

## Keeping space free

- **Old files.** Attachments are deleted 180 days after their ticket was closed (`ATTACHMENT_RETENTION_DAYS`, at least 30).
  The tickets and the statistics stay.
- **Files without a ticket** are deleted after a day. If most files suddenly have no ticket, nothing is deleted:
  that looks like missing tickets, not like leftover files.
- **Short-lived logs** (form submissions, failed logins) are deleted after a day, and the repair history after 90 days.

### When 80% of the space is used

1. **Everything is saved to an Excel file**, and the managers get an e-mail with a link and a notice in the bell of the staff site. The same happens at 90% and at 95%.
   Each threshold acts once, and counts again only after usage drops below 75%.
2. **Files:** attachments of closed tickets are deleted, the longest closed first, until 60% is used.
   A ticket closed in the last 30 days keeps its file. The Excel file does not contain the attachments.
3. **Ticket details:** for tickets closed over a year ago, the description, the conversation and the requester's details are removed,
   but **only after a manager downloaded the backup that holds them**. The number, type, team, handler, times and rating stay,
   so the statistics do not change. A ticket that changed after the backup was made is left alone.

To see it work before space runs out, a manager can run a test in Settings: it makes a real Excel file, sends the e-mail and shows the notice,
all marked as a test. It deletes nothing and does not count as a threshold.

Open tickets are never touched. If nobody downloads the backup, no ticket details are removed.

Postgres reuses the room this frees, so the database stops growing, but its measured size hardly drops.

The space limits default to the free Supabase plan. On a bigger plan set `DB_LIMIT_MB` and `STORAGE_LIMIT_MB`.

### The Excel backup

Six sheets: a summary (how many tickets, from when to when, how many were resolved, and the overall averages), statistics by request type, team and handler, all tickets with their ratings
and the whole conversation in the same row (who wrote each message, and when), and the reopened tickets. Managers can also make one at any time in Settings.

The file holds names, phone numbers and ratings, so it is **not attached** to the e-mail. The link works only after
a manager signs in. The files are in a private bucket with no access policy. The last three are kept, and so is every
backup that ticket details were removed on the strength of.

## How it runs without a scheduler

The free hosting plan allows one scheduled run a day, which is too slow for an e-mail. The quick repairs therefore run
in the background of requests that happen anyway: the staff bell, a new ticket, and `/api/health`.
The database lets one caller through every two minutes ([`claim_job`](../supabase/migrations/20261227120000_self_healing.sql)),
so many open pages cost no more than one.

At night, when nobody uses the system, an uptime monitor that calls `/api/health` every few minutes keeps it going.

## What managers see

Nothing, as long as everything repairs itself. An e-mail is sent only when a person is needed: space is running out,
e-mails failed every try, tickets nobody picked up, or a backup that could not be made. The managers' mailbox is set in
Settings. Left empty, alerts go to every active manager.

For troubleshooting, every repair is written to the server log (`repair.done`) and to the `system_repairs` table for 90 days.

## What it cannot do

- **It does not fix its own code.** It recovers from the failures above. A new bug still needs a developer. Errors are
  in the server logs, by event name and without personal data.
- **It cannot send an alert while the mail server is down.** The alert waits with the other e-mails and goes out when the server is back.
- **It cannot run while the hosting or the database is completely down.** An outside uptime monitor on `/api/health` covers that.
- **One backup holds the newest 50,000 tickets** (`BACKUP_MAX_TICKETS`). Anything left out is stated in the file and in the e-mail.

## How it is tested

[`tests/unit/self-healing.spec.ts`](../tests/unit/self-healing.spec.ts) covers the rules: what is worth another try, and when a threshold acts.
[`tests/e2e/self-healing.spec.ts`](../tests/e2e/self-healing.spec.ts) covers the repairs on the local stack, including a connection
that is cut while the form is being sent, who may download a backup, and that no details are removed before a download.
