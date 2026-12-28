-- A progress photo row may only name a file in its owner's own folder.
--
-- progress_photos.storage_path is a Cloudinary public_id: the server signs a
-- viewing link for whatever it says, and deleting the row deletes that file.
-- RLS checked whose ROW it was (user_id = auth.uid()) but nothing checked whose
-- FILE it named, so a signed-in person could insert a row of their own pointing
-- at someone else's photo. The web app now refuses such a path when saving,
-- showing and deleting (apps/web/lib/photo-path.ts); this is the same rule for
-- a write that goes straight to the API.
--
-- NOT VALID: every new or changed row is held to it at once, and a row from
-- before is not a reason for the release to fail. To look for one:
--   select id, user_id from public.progress_photos
--   where not starts_with(storage_path, 'voinic/progress/' || user_id::text || '/');

alter table public.progress_photos drop constraint if exists progress_photos_own_folder;
alter table public.progress_photos add constraint progress_photos_own_folder
  check (starts_with(storage_path, 'voinic/progress/' || user_id::text || '/')) not valid;
