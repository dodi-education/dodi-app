-- Game milestones and reward accessories.
--
-- A game may declare named milestones (an Advent calendar's doors, a game's
-- levels). Each can name a reward accessory and a date from which it is
-- available. The host, not the game, grants the reward.
--
-- games.milestones follows success_criteria: a jsonb holding an enc:v1: STRING
-- scalar on private games (sealed Milestones JSON), a plain object on system
-- games and publication copies. On a publication copy the reward ids are
-- published_character_assets ids of the same publisher (checked on submit).
--
-- published_character_assets.is_reward marks an accessory published together
-- with a game as its reward: hidden from the Discover accessory list and not
-- addable from there; kids get it only by reaching the milestone.

ALTER TABLE public.games
  ADD COLUMN milestones jsonb DEFAULT '{}'::jsonb NOT NULL;

COMMENT ON COLUMN public.games.milestones IS
  'jsonb holding an enc:v1: STRING scalar for private games (sealed Milestones JSON); a plain object { v, items: [{ key, label, reward, availableOn }] } for system games and publication copies. Server cannot decrypt the private form.';

ALTER TABLE public.published_character_assets
  ADD COLUMN is_reward boolean DEFAULT false NOT NULL,
  ADD COLUMN name_translations jsonb DEFAULT '{}'::jsonb NOT NULL,
  ADD CONSTRAINT published_character_assets_name_translations_check CHECK (
    jsonb_typeof(name_translations) = 'object' AND octet_length(name_translations::text) <= 4000
  );

COMMENT ON COLUMN public.published_character_assets.is_reward IS
  'Published as a game reward: hidden from the Discover list and not addable; kids unlock it by reaching a milestone of a game by the same publisher.';
COMMENT ON COLUMN public.published_character_assets.name_translations IS
  'Translated names by locale, e.g. {"de": "Nikolausmütze"}. name is the fallback.';

-- reverse:
-- ALTER TABLE public.published_character_assets
--   DROP CONSTRAINT published_character_assets_name_translations_check,
--   DROP COLUMN name_translations,
--   DROP COLUMN is_reward;
-- ALTER TABLE public.games DROP COLUMN milestones;
