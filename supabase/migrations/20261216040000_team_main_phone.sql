-- Main phone number per team, next to the internal phone and VoIP.
alter table teams add column contact_main_phone text check (length(contact_main_phone) <= 40);
grant update (contact_main_phone) on teams to authenticated;  -- managers only, via RLS policy
