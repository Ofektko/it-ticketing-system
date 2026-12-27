# Features

What each person can do. For the short version, see the [README](../README.md).

### For employees (no login)
- Hebrew/RTL, mobile-friendly form with **exactly the fields of the organization's existing form**: full name, e-mail (optional, for updates), phone, floor (fixed list), room/area, request type (15 types + "other" with free text), detailed description
- Optional attachment (image/PDF, max 5 MB).
- A private, **live** tracking page that updates by itself while it is open (every 10 s, paused while the requester is typing or the tab is hidden): status and progress, replies from IT, a **1–5 star rating** after resolution and a one-click **reopen**
- **Reply box** on every open ticket. An answer to a waiting ticket puts it back in progress and restarts its clock
- E-mails: confirmation with the tracking link on submit, **IT's replies** and requests for an answer, **what was done** and a **1–5 star rating request** when the ticket is resolved, and the **cancellation reason** with a one-click "reopen" when it is cancelled

### For technicians
- **Automatic routing:** every request type maps to a team (`category_routing` table). Managers change it on the **Users & teams** screen, with no redeploy
- **Team queues:** "Open tickets – Team Field / Team Desk / All teams". Each technician lands on their own team's queue, with these columns: last update, status, opened, room, floor, phone, name, description, request type, ticket ID, latest note, team, assignee
- **Transfer between teams** with a **mandatory note**. The ticket returns to the new team's unassigned queue and that team gets an e-mail
- **Cancel** with a **mandatory reason**, which is e-mailed to the requester
- Status, urgency (set by IT during triage) and assignee (limited to the handling team), plus internal notes vs. public replies
- **Notification bell** with a red count of new messages from requesters. Choosing one opens the ticket ready to reply. Each login has its own count, for its own team (managers and logins without a team: all teams). Managers also see there that space is running out, at 80%, 90% and 95%
- A reply is e-mailed to the requester and can also **wait for their answer**, in the same e-mail. **Resolving needs a closing note**, which the requester receives
- Full audit timeline and KPI cards per team: open, unhandled, today, resolved in the last 7 days, and a tile for tickets that need urgent handling
- The queue shows work-stopping tickets in red and tickets that need urgent handling in bright red or orange, sorted first. Technicians see no targets or hour definitions, only what needs attention
- Excel-compatible CSV export

### For managers
- The same queue for all teams, plus dashboard tiles: every count shows how many of its tickets are **work-stopping**, average handling time (overall and for work-stopping tickets) and average rating
- Analytics: requests by type, top handlers, SLA compliance, ratings and feedback, reopened tickets, drill-down from any number

### Behind the scenes (managers, Settings and Users & teams)
- Response targets: work-stopping tickets (default 4 working hours) and routine tickets (default 8). They drive the "needs urgent handling" mark and the compliance figures, and are edited in Settings with no redeploy
- **Backup and alerts:** the managers' alert mailbox and Excel backups. Repairs happen behind the scenes ([details](self-healing.md))
- How times are counted (working hours Sun–Thu, waiting-for-customer excluded), logins, teams, alert mailboxes, routing, handlers and team contact details

### Roles
| | Technician | Manager |
|---|---|---|
| Team queues, handle / transfer / cancel tickets | ✓ | ✓ |
| Requester **ratings and feedback** on the staff site (ticket page, KPI, export) | – | ✓ |
| Analytics dashboard | – | ✓ |
| **Users & teams** screen: create / deactivate logins, roles, teams, alert mailboxes, routing | – | ✓ |

Ratings live in a separate `ticket_feedback` table whose RLS policy allows **managers only**. Technicians get zero rows from it even when they call the API directly, and they can't promote themselves to manager.
