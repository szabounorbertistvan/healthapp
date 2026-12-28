-- pgTAP · a progress photo row names only a file in its owner's own folder
-- (migration 20261228100000).

begin;
create extension if not exists pgtap with schema extensions;
select plan(4);

insert into auth.users (id, email, raw_user_meta_data) values
  ('ab000000-0000-0000-0000-000000000001', 'owner@photos.local', '{"full_name":"Owner","username":"pp_owner"}'),
  ('ab000000-0000-0000-0000-000000000002', 'other@photos.local', '{"full_name":"Other","username":"pp_other"}');

select set_config('role', 'authenticated', true);
select set_config('request.jwt.claims', '{"sub":"ab000000-0000-0000-0000-000000000001","role":"authenticated"}', true);

select lives_ok($$ insert into public.progress_photos (id, user_id, date, pose, storage_path) values
  ('ab000000-0000-0000-0000-0000000000f1', 'ab000000-0000-0000-0000-000000000001', '2026-12-28', 'front',
   'voinic/progress/ab000000-0000-0000-0000-000000000001/2026-12-28_front_ab12cd34') $$,
  'a person records a photo from their own folder');
select throws_ok($$ insert into public.progress_photos (user_id, date, pose, storage_path) values
  ('ab000000-0000-0000-0000-000000000001', '2026-12-28', 'front',
   'voinic/progress/ab000000-0000-0000-0000-000000000002/2026-12-28_front_ab12cd34') $$,
  '23514', null, 'a row of one''s own cannot name someone else''s photo');
select throws_ok($$ update public.progress_photos
  set storage_path = 'voinic/progress/ab000000-0000-0000-0000-000000000002/2026-12-28_front_ab12cd34'
  where id = 'ab000000-0000-0000-0000-0000000000f1' $$,
  '23514', null, 'nor be pointed at one afterwards');
select throws_ok($$ insert into public.progress_photos (user_id, date, pose, storage_path) values
  ('ab000000-0000-0000-0000-000000000001', '2026-12-28', 'front', 'voinic/coach-documents/x/y') $$,
  '23514', null, 'nor at a file outside the progress folders');

select * from finish();
rollback;
