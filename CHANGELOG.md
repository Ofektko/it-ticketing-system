# Changelog

This project follows [Semantic Versioning](https://semver.org).

## [Unreleased]

The system recovers from common failures by itself. See [docs/self-healing.md](docs/self-healing.md).

### Added
- Failed e-mails are kept and sent again, for almost three days
- A ticket is saved on a second try when the database does not answer, and the same request never opens two tickets
- A ticket is saved without its file when the file cannot be stored, and both sides are told
- A crashed page recovers by itself, and a form whose sending was cut off comes back filled in
- At 80%, 90% and 95% of the space, an Excel backup with statistics is made and the managers get a link to it by e-mail and a notice in their bell
- From 80%, room is made: old files of closed tickets go first, and details of tickets closed over a year ago go once a manager has downloaded the backup. The statistics do not change
- Settings: the managers' mailbox, and backups on demand, and a test of the space alert that deletes nothing
- Space limits can be set for bigger plans (`DB_LIMIT_MB`, `STORAGE_LIMIT_MB`)

### Changed
- Files that belong to no ticket are removed, and a missed daily maintenance is made up
- One failed step no longer stops the rest of the daily maintenance
- The daily alert reports e-mails only when the automatic tries did not solve them

### Upgrade
- Apply `20261227120000_self_healing.sql`, `20261227130000_free_space.sql`, `20261228000000_capacity_bell.sql` and `20261228100000_server_grants.sql`, in order, before deploying

## [1.1.0] - 2026-12-27

The requester and IT can now talk to each other in both directions.

### Added
- Two-way updates: IT's replies and requests for an answer are e-mailed to the requester, who answers from a reply box on the tracking page. The answer returns a waiting ticket to "in progress", restarts its clock and notifies the team
- Notification bell for staff with a count of new requester messages
- The confirmation e-mail explains that the tracking page is also the place to talk to the team

### Changed
- Resolving a ticket needs a closing note, which is included in the closing e-mail
- Contact card on the tracking page: team name and hours on top, then one number per row
- Shorter wording without parentheses in the ticket history and the reply options
- The tracking page shows a waiting ticket as "waiting for your answer"; staff keep their own wording

### Fixed
- The requester's replies are readable in dark mode

### Upgrade
- Apply the two `20261227…` migrations, in order, before deploying

## [1.0.0] - 2026-12-26

First public release.

### For employees
- Request form with no login, 15 request types plus "other", optional attachment
- Private tracking page that refreshes itself, with replies, rating and one-click reopen
- E-mail on submit, on resolution and on cancellation

### For technicians
- Automatic routing by request type, team queues, transfer between teams with a mandatory note
- Work-stopping tickets recognised from the description and shown first

### For managers
- Analytics with drill-down, response-time targets in working hours, ratings
- Users, teams and routing managed on screen

### Security
- Row-level security on every table, no rights for the anonymous role
- Content Security Policy, login lockout, upload checks by real file content
- Security scanners on every push and weekly
