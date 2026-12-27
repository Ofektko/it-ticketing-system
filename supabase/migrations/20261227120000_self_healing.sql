-- Self-healing: the system recovers from known failures by itself and tells managers what it did.
--   1. mail_outbox      – e-mails that failed, waiting for another try.
--   2. system_repairs   – what was repaired and when (no personal data), shown to managers.
--   3. maintenance_state– when a recurring job last ran, so only one server runs it at a time.
--   4. helpers for the maintenance job, all callable by the server only.
--   5. a private bucket for the automatic Excel backups.

-- ---------- 1. E-mails waiting for another try ----------
-- Holds message content, so nobody but the server can read it. A row is deleted once it is sent or given up.
create table mail_outbox (
  id              bigint generated always as identity primary key,
  ticket_id       bigint references tickets (id) on delete cascade, -- null: an e-mail to the managers
  label           text not null,                                    -- how the ticket's history names it
  recipient       text not null,
  subject         text not null,
  html            text not null,
  body_text       text not null,
  attempts        int  not null default 1,                          -- sends tried so far
  next_attempt_at timestamptz not null default now() + interval '2 minutes',
  created_at      timestamptz not null default now()
);
create index mail_outbox_due_idx on mail_outbox (next_attempt_at);
create index mail_outbox_ticket_idx on mail_outbox (ticket_id);
alter table mail_outbox enable row level security;
revoke all on mail_outbox from anon, authenticated;
grant all on mail_outbox to service_role;

-- Hands out the messages that are due. Taking one also schedules its next try, so two servers never
-- send the same message, and one that dies half way does not lose it.
create or replace function claim_mail(p_limit int default 10)
returns setof mail_outbox
language sql volatile security invoker set search_path = public as $$
  update mail_outbox m
  set attempts = m.attempts + 1,
      next_attempt_at = now() + case m.attempts
        when 1 then interval '10 minutes'
        when 2 then interval '1 hour'
        when 3 then interval '4 hours'
        when 4 then interval '12 hours'
        else interval '24 hours' end
  where m.id in (
    select id from mail_outbox where next_attempt_at <= now()
    order by next_attempt_at limit p_limit
    for update skip locked)
  returning m.*;
$$;

-- ---------- 2. What was repaired ----------
create table system_repairs (
  id         bigint generated always as identity primary key,
  kind       text not null check (kind ~ '^[a-z_]{2,40}$'),
  amount     int  not null default 1,
  ticket_id  bigint references tickets (id) on delete cascade,
  created_at timestamptz not null default now()
);
create index system_repairs_at_idx on system_repairs (created_at desc);
create index system_repairs_ticket_idx on system_repairs (ticket_id);
alter table system_repairs enable row level security;
create policy "managers read repairs" on system_repairs for select to authenticated using (is_manager());
revoke all on system_repairs from anon, authenticated;
grant select on system_repairs to authenticated;
grant all on system_repairs to service_role;

-- ---------- 3. Recurring jobs ----------
create table maintenance_state (
  key    text primary key,
  ran_at timestamptz not null default now(),
  level  int not null default 0   -- capacity: the last threshold (percent) that was handled
);
alter table maintenance_state enable row level security;
create policy "managers read maintenance state" on maintenance_state for select to authenticated using (is_manager());
revoke all on maintenance_state from anon, authenticated;
grant select on maintenance_state to authenticated;
grant all on maintenance_state to service_role;
-- "daily" starts now, so a fresh installation does not think that it missed a day.
insert into maintenance_state (key) values ('daily'), ('capacity');

-- True for exactly one caller when at least p_every passed since the job last ran.
create or replace function claim_job(p_key text, p_every interval)
returns boolean
language sql volatile security invoker set search_path = public as $$
  with claimed as (
    insert into maintenance_state as s (key, ran_at) values (p_key, now())
    on conflict (key) do update set ran_at = now() where s.ran_at <= now() - p_every
    returning 1)
  select exists (select 1 from claimed);
$$;

-- ---------- 4. Helpers ----------
-- Files with no ticket: the ticket was never saved, or was deleted. A day of grace protects a form
-- that is being submitted right now.
create or replace function orphan_attachments(p_limit int default 200, p_grace interval default interval '24 hours')
returns table (name text, total_files bigint, total_orphans bigint)
language sql stable security definer set search_path = public, storage as $$
  with files as (
    select o.name, o.created_at,
      not exists (select 1 from tickets t where t.attachment_path = o.name) as orphan
    from storage.objects o
    where o.bucket_id = 'attachments' and o.name not like '%.emptyFolderPlaceholder'
  )
  select f.name, (select count(*) from files), count(*) over ()
  from files f
  where f.orphan and f.created_at < now() - p_grace
  order by f.created_at
  limit p_limit;
$$;
create index tickets_attachment_path_idx on tickets (attachment_path) where attachment_path is not null;

-- The requester answered, but the ticket is still marked as waiting for them (the second step of saving
-- the answer failed). Their clock is stopped and nobody would look at it, so put it back in progress.
create or replace function resume_answered_tickets()
returns setof bigint
language sql volatile security invoker set search_path = public as $$
  update tickets t set status = 'in_progress'
  where t.status = 'waiting' and exists (
    select 1 from ticket_events e
    where e.ticket_id = t.id and e.kind = 'requester_reply' and e.created_at < now() - interval '2 minutes'
      and not exists (
        select 1 from ticket_events later
        where later.ticket_id = t.id and later.id > e.id and later.kind in ('status', 'reply')))
  returning t.id;
$$;

-- Same as before, but e-mails count only when the automatic retries did not solve them.
create or replace function system_health()
returns jsonb language sql stable security definer set search_path = public, storage as $$
  select jsonb_build_object(
    'db_bytes', pg_database_size(current_database()),
    'storage_bytes', (select coalesce(sum((metadata->>'size')::bigint), 0) from storage.objects),
    'mail_stuck', (select count(*) from mail_outbox where created_at < now() - interval '6 hours'),
    'mail_given_up_24h', (select coalesce(sum(amount), 0) from system_repairs
                          where kind = 'mail_given_up' and created_at > now() - interval '24 hours'),
    'overdue_open', (select count(*) from tickets t where overdue(t)),
    'new_unassigned_24h', (select count(*) from tickets where status = 'new' and handler_id is null and created_at < now() - interval '24 hours')
  )
$$;

-- Computed columns for the Excel backup, by the same rules as the analytics page.
create or replace function handling_hours(t tickets)
returns numeric language sql stable set search_path = public as $$
  select round(sla_hours(t.id, t.taken_at, t.closed_at), 2)
$$;
create or replace function sla_met(t tickets)
returns boolean language sql stable set search_path = public as $$
  select case when t.status = 'resolved' then sla_hours(t.id, t.created_at, t.closed_at) <= sla_target(t.urgency) end
$$;

revoke all on function claim_mail(int), claim_job(text, interval), orphan_attachments(int, interval), resume_answered_tickets(),
  system_health(), handling_hours(tickets), sla_met(tickets) from public, anon, authenticated;
grant execute on function claim_mail(int), claim_job(text, interval), orphan_attachments(int, interval), resume_answered_tickets(),
  system_health(), handling_hours(tickets), sla_met(tickets) to service_role;

-- ---------- 5. Excel backups ----------
-- No policy: only the server reads this bucket, after checking that the caller is a manager.
insert into storage.buckets (id, name, public, allowed_mime_types)
values ('backups', 'backups', false, array['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'])
on conflict (id) do nothing;
