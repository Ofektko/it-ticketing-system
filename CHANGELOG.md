# Changelog

This project follows [Semantic Versioning](https://semver.org).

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
