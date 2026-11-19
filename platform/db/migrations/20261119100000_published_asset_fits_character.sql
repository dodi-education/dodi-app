-- Which character a published avatar or accessory is shaped for.
--
-- An accessory rides on a socket, which every avatar places itself, so it
-- lands in the right spot on any avatar. Its shape, though, is fitted to one
-- character (a rim cast onto dodi's head, a collar round dodi's neck) and can
-- float or clip on another. fits_character is the light link between the two:
--   - accessory: the character it was fitted to (its manifest's fitted_to);
--   - avatar: the character whose accessories fit it (its manifest's base, or
--     its own name when it has its own shape).
-- An accessory fits an avatar well when both name the same character. It is a
-- hint for lists and pickers, never a lock: any accessory can be worn on any
-- avatar, and a reward is granted whatever the kid's companion looks like.
--
-- The platform reads the value from the validated file on submit, as it does
-- socket. Rows submitted before this column stay NULL (unknown) until they are
-- submitted again. A family's private assets carry the same value inside their
-- sealed meta (fitsCharacter); the server never sees it.

ALTER TABLE public.published_character_assets
  ADD COLUMN fits_character text,
  ADD CONSTRAINT published_character_assets_fits_character_check CHECK (
    fits_character IS NULL OR fits_character ~ '^[a-z0-9]([a-z0-9_-]{0,38}[a-z0-9])?$'
  );

COMMENT ON COLUMN public.published_character_assets.fits_character IS
  'The character this asset is shaped for, as a slug: an accessory''s fitted_to, an avatar''s base (or own name). NULL = unknown. A hint, never a lock.';

-- reverse:
-- ALTER TABLE public.published_character_assets
--   DROP CONSTRAINT published_character_assets_fits_character_check,
--   DROP COLUMN fits_character;
