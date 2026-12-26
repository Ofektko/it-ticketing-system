-- Two-way updates, part 1: new timeline entry kinds.
-- In a file of its own: Postgres can't use a new enum value in the transaction that adds it.
alter type event_kind add value if not exists 'requester_reply'; -- the requester answered from the tracking page
alter type event_kind add value if not exists 'resolution';      -- what was done (mandatory when resolving, sent to the requester)
