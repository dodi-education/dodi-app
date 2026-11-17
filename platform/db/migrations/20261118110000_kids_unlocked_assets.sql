-- What a kid has unlocked by playing (reward accessories).
--
-- E2EE like the kid's other sealed fields: an enc:v1: record sealed
-- client-side under the account vault key. The server never learns which
-- milestones a kid reached or which rewards they own. The set only grows; the
-- client refetches, unions and writes it back.

ALTER TABLE public.kids
  ADD COLUMN unlocked_assets_enc text,
  ADD CONSTRAINT kids_unlocked_assets_enc_length_check CHECK (
    unlocked_assets_enc IS NULL OR char_length(unlocked_assets_enc) <= 20000
  );

COMMENT ON COLUMN public.kids.unlocked_assets_enc IS
  'enc:v1 sealed JSON UnlockedAssets. NULL = none. Never jsonb.';

-- reverse:
-- ALTER TABLE public.kids
--   DROP CONSTRAINT kids_unlocked_assets_enc_length_check,
--   DROP COLUMN unlocked_assets_enc;
