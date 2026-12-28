-- pgTAP · a new client is not at risk (20261228110000).
--
-- compute_adherence_snapshots() stops at needs_attention, and tells the coach
-- nothing, for the first seven days since the account was made or since the
-- current coach started, whichever is later. After that an empty week is
-- at_risk and the coach hears about it, as before.
--
-- Run with a local stack up:  npm run db:test
-- or without Docker:          node scripts/pgtest/run.mjs adherence_grace

begin;
create extension if not exists pgtap with schema extensions;
select plan(8);

-- 01 coach · 02 new account · 03 old account, new coach · 04 old account, old coach · 05 last day of grace
insert into auth.users (id, email, raw_user_meta_data) values
  ('ad000000-0000-0000-0000-000000000001', 'coach@grace.local', '{"full_name":"Coach","username":"grace_coach"}'),
  ('ad000000-0000-0000-0000-000000000002', 'fresh@grace.local', '{"full_name":"Fresh","username":"grace_fresh"}'),
  ('ad000000-0000-0000-0000-000000000003', 'moved@grace.local', '{"full_name":"Moved","username":"grace_moved"}'),
  ('ad000000-0000-0000-0000-000000000004', 'quiet@grace.local', '{"full_name":"Quiet","username":"grace_quiet"}'),
  ('ad000000-0000-0000-0000-000000000005', 'sixth@grace.local', '{"full_name":"Sixth","username":"grace_sixth"}');
update public.users set created_at = now() - interval '90 days'
 where id::text like 'ad000000%' and id <> 'ad000000-0000-0000-0000-000000000002';

insert into public.trainer_clients (coach_id, client_id, status, started_at)
select 'ad000000-0000-0000-0000-000000000001', c.id::uuid, 'active', now() - c.ago
from (values
  ('ad000000-0000-0000-0000-000000000002', interval '0 days'),
  ('ad000000-0000-0000-0000-000000000003', interval '1 day'),
  ('ad000000-0000-0000-0000-000000000004', interval '7 days'),
  ('ad000000-0000-0000-0000-000000000005', interval '6 days')
) as c(id, ago);

select lives_ok($$select public.compute_adherence_snapshots()$$, 'the weekly job runs');

create or replace function pg_temp.sig(p_user uuid) returns text language sql as $fn$
  select signal::text from public.adherence_snapshots where user_id = p_user;
$fn$;
select is(pg_temp.sig('ad000000-0000-0000-0000-000000000002'), 'needs_attention', 'a new account is not at risk');
select is(pg_temp.sig('ad000000-0000-0000-0000-000000000003'), 'needs_attention', 'an old account with a new coach is not at risk');
select is(pg_temp.sig('ad000000-0000-0000-0000-000000000005'), 'needs_attention', 'day six is still grace');
select is(pg_temp.sig('ad000000-0000-0000-0000-000000000004'), 'at_risk', 'after seven days an empty week is at risk');

select is(
  (select string_agg(payload ->> 'client_id', ',') from public.notifications
    where user_id = 'ad000000-0000-0000-0000-000000000001' and category = 'client_at_risk'),
  'ad000000-0000-0000-0000-000000000004',
  'the coach is told only about the client past the grace period');

select is((select distinct formula_version::int from public.adherence_snapshots where user_id::text like 'ad000000%'), 2,
  'snapshots are stamped with formula v2');
select ok(not has_function_privilege('authenticated', 'public.compute_adherence_snapshots(date)', 'execute'),
  'still nobody signed in can run the job');

select * from finish();
rollback;
