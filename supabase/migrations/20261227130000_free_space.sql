-- Making room at 80% of the space, by the owner's rule:
--   * files of closed tickets, oldest first, never of a ticket closed in the last 30 days;
--   * the details of tickets closed over a year ago, only after a manager downloaded a backup that holds them.
-- Open tickets are never touched, and the statistics do not change.

-- One row per stored Excel backup: what it covers, and whether a manager has a copy.
create table backups (
  name          text primary key,
  started_at    timestamptz not null,  -- before the first row was read: later changes are not in the file
  from_ticket   bigint not null,
  to_ticket     bigint not null,
  downloaded_at timestamptz,
  used_at       timestamptz            -- details were removed on the strength of this file, so it is never deleted
);
alter table backups enable row level security; -- no policies: server only
revoke all on backups from anon, authenticated;
grant all on backups to service_role;

-- The details of this ticket are only in the Excel backup.
alter table tickets add column archived_at timestamptz;

-- Files that may go when space runs out, the longest closed first.
create or replace function removable_files(p_limit int default 200)
returns table (id bigint, attachment_path text, bytes bigint)
language sql stable security definer set search_path = public, storage as $$
  select t.id, t.attachment_path, coalesce((o.metadata->>'size')::bigint, 0)
  from tickets t
  join storage.objects o on o.bucket_id = 'attachments' and o.name = t.attachment_path
  where t.status in ('resolved', 'cancelled') and t.closed_at < now() - interval '30 days'
  order by t.closed_at
  limit p_limit;
$$;

-- Removes the free text and the personal details of old closed tickets, and keeps everything the statistics
-- use: number, type, team, handler, times, status history and rating. Returns how many tickets were done.
-- Only tickets covered by the last downloaded backup, and unchanged since it was made.
create or replace function archive_tickets(p_limit int default 500)
returns int
language plpgsql volatile security invoker set search_path = public as $$
declare
  b backups;
  ids bigint[];
begin
  select * into b from backups where downloaded_at is not null order by started_at desc limit 1;
  if not found then return 0; end if;

  select array_agg(x.id) into ids from (
    select t.id from tickets t
    where t.archived_at is null and t.status in ('resolved', 'cancelled')
      and t.closed_at < now() - interval '1 year'
      and t.id between b.from_ticket and b.to_ticket and t.updated_at < b.started_at
      and not exists (select 1 from ticket_feedback f where f.ticket_id = t.id and f.created_at >= b.started_at)
    order by t.id limit p_limit
    for update skip locked) x;
  if ids is null then return 0; end if;

  delete from ticket_events where ticket_id = any (ids);
  update ticket_feedback set comment = null where ticket_id = any (ids);
  update ticket_reopens set message = null, prev_feedback = null where ticket_id = any (ids);
  update tickets set
    requester_name = 'בארכיון', requester_phone = '000', requester_email = null, room = '-',
    description = 'הפרטים נמצאים בגיבוי האקסל', details = null,
    cancel_reason = case when cancel_reason is not null then 'הפרטים נמצאים בגיבוי האקסל' end,
    archived_at = now()
  where id = any (ids);
  update backups set used_at = coalesce(used_at, now()) where name = b.name;
  return cardinality(ids);
end $$;

revoke all on function removable_files(int), archive_tickets(int) from public, anon, authenticated;
grant execute on function removable_files(int), archive_tickets(int) to service_role;
