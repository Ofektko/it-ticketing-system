-- The managers' bell also says that space is running out: one notice for each threshold (80, 90, 95%).
-- Level 0 is a test that a manager started from Settings, and is shown for a day.
-- The rows go when usage drops again, so the next time a threshold is reached it is news again.
create table capacity_notices (
  level        int primary key,
  used_percent int not null,
  backup       text,                              -- null: the Excel backup failed and is tried again
  created_at   timestamptz not null default now()
);
create table capacity_notice_reads (
  technician_id uuid not null default auth.uid() references technicians (id) on delete cascade,
  level         int  not null references capacity_notices (level) on delete cascade,
  primary key (technician_id, level)
);
create index capacity_notice_reads_level_idx on capacity_notice_reads (level);

alter table capacity_notices enable row level security;
create policy "managers read capacity notices" on capacity_notices
  for select to authenticated using (is_manager());
alter table capacity_notice_reads enable row level security;
create policy "managers read own capacity reads" on capacity_notice_reads
  for select to authenticated using (is_manager() and technician_id = auth.uid());
create policy "managers add own capacity reads" on capacity_notice_reads
  for insert to authenticated with check (is_manager() and technician_id = auth.uid());

revoke all on capacity_notices, capacity_notice_reads from anon, authenticated;
grant select on capacity_notices to authenticated;
grant select, insert on capacity_notice_reads to authenticated;
grant all on capacity_notices, capacity_notice_reads to service_role;

-- The notice the caller has not seen: the highest threshold (a lower one says nothing new), or else a test.
-- RLS applies: managers only.
create or replace function capacity_notice()
returns json
language sql stable security invoker set search_path = public as $$
  select row_to_json(n) from capacity_notices n
  where (n.level = (select max(level) from capacity_notices where level > 0)
         or (n.level = 0 and n.created_at > now() - interval '1 day'))
    and not exists (select 1 from capacity_notice_reads r where r.level = n.level and r.technician_id = auth.uid())
  order by n.level desc limit 1;
$$;

create or replace function mark_capacity_read(p_level int)
returns void
language sql security invoker set search_path = public as $$
  insert into capacity_notice_reads (level) select level from capacity_notices where level = p_level
  on conflict do nothing;
$$;

revoke all on function capacity_notice(), mark_capacity_read(int) from public, anon;
grant execute on function capacity_notice(), mark_capacity_read(int) to authenticated;
