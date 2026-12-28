-- The server key gets the rights that the Excel backup, the clean-up and the reopen reason need.
-- Newer Supabase projects grant it nothing by default, so there the backup failed with "permission denied".
grant execute on function business_hours(timestamptz, timestamptz), sla_hours(bigint, timestamptz, timestamptz),
  sla_age(tickets), sla_target(ticket_urgency), sla_target(tickets), overdue(tickets) to service_role;
grant select, insert, update, delete on ticket_reopens, ticket_status_log to service_role;
