-- Two-way updates, part 2: the staff notification bell.
-- One row per staff login and ticket: the last timeline entry that login has seen.
create table ticket_reads (
  technician_id uuid not null default auth.uid() references technicians (id) on delete cascade,
  ticket_id     bigint not null references tickets (id) on delete cascade,
  last_event_id bigint not null,
  primary key (technician_id, ticket_id)
);
create index ticket_reads_ticket_idx on ticket_reads (ticket_id);

alter table ticket_reads enable row level security;
create policy "staff read own reads" on ticket_reads
  for select to authenticated using (is_staff() and technician_id = auth.uid());
create policy "staff add own reads" on ticket_reads
  for insert to authenticated with check (is_staff() and technician_id = auth.uid());
create policy "staff update own reads" on ticket_reads
  for update to authenticated using (is_staff() and technician_id = auth.uid())
  with check (is_staff() and technician_id = auth.uid());

revoke all on ticket_reads from anon, authenticated;
grant select, insert, update on ticket_reads to authenticated;
grant all on ticket_reads to service_role;

create index ticket_events_requester_idx on ticket_events (ticket_id, id)
  where kind in ('requester_reply', 'reopen');

-- Messages from requesters the caller has not seen yet, on open tickets: the caller's team, or
-- every team for managers and logins without a team. RLS applies: non-staff get nothing.
create or replace function requester_inbox(p_limit int default 20)
returns json
language sql stable security invoker set search_path = public as $$
  with me as (
    select id, case when role = 'manager' then null else team end as team, created_at
    from technicians where id = auth.uid() and active
  ),
  unread as (
    select e.id, e.ticket_id, e.kind, left(e.body, 140) as body, e.created_at, t.requester_name
    from me
    join tickets t on t.status in ('new', 'in_progress', 'waiting') and (me.team is null or t.team = me.team)
    join ticket_events e on e.ticket_id = t.id and e.kind in ('requester_reply', 'reopen')
    left join ticket_reads r on r.ticket_id = t.id and r.technician_id = me.id
    where e.id > coalesce(r.last_event_id, 0)
      and e.created_at >= me.created_at   -- a new login does not start with old messages
  )
  select json_build_object(
    'count', (select count(*) from unread),
    'items', coalesce((select json_agg(u order by u.id desc)
                       from (select * from unread order by id desc limit least(p_limit, 50)) u), '[]'::json)
  );
$$;

-- Marks a ticket as seen up to an entry; never moves backwards (e.g. from an old tab).
create or replace function mark_ticket_read(p_ticket bigint, p_event bigint)
returns void
language sql security invoker set search_path = public as $$
  insert into ticket_reads (technician_id, ticket_id, last_event_id)
  values (auth.uid(), p_ticket, p_event)
  on conflict (technician_id, ticket_id)
  do update set last_event_id = greatest(ticket_reads.last_event_id, excluded.last_event_id);
$$;

revoke all on function requester_inbox(int), mark_ticket_read(bigint, bigint) from public, anon;
grant execute on function requester_inbox(int), mark_ticket_read(bigint, bigint) to authenticated;
