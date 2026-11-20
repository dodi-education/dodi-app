-- games.kid_id goes away: "Who can play" (game_sharings) is the only audience.
--
-- The column dates from when a kid could create a game and own it. Parents
-- create every game now, but the create route still demanded a kid, so the
-- apps filled in one the parent never chose (the first picked kid, or the
-- family's first kid for copies, remixes and imports) and never updated it.
-- That hidden value had two effects nobody asked for:
--   - the kid could always play the game, whatever "Who can play" said;
--   - deleting that kid's profile deleted the game (ON DELETE CASCADE).
--
-- 1. Keep every game's audience exactly as the settings show it today. A game
--    with no sharing rows fell back to the kid in kid_id, so it gets that
--    kid's sharing row. Games with any sharing row keep just those rows.
--    (System games and publication copies carry no kid_id.)
INSERT INTO public.game_sharings (game_id, account_id, kid_id)
SELECT g.id, g.account_id, g.kid_id
FROM public.games g
JOIN public.kids k ON k.id = g.kid_id AND k.account_id = g.account_id
WHERE NOT EXISTS (
  SELECT 1
  FROM public.game_sharings s
  WHERE s.game_id = g.id AND s.account_id = g.account_id
);

-- 2. The system-row check named the column; the same rule without it.
ALTER TABLE public.games DROP CONSTRAINT games_system_row_check;
ALTER TABLE public.games ADD CONSTRAINT games_system_row_check CHECK (
  ((is_system = true) AND (account_id IS NULL) AND (system_key IS NOT NULL))
  OR ((is_system = false) AND (account_id IS NOT NULL) AND (system_key IS NULL))
);

-- 3. The only index leading with account_id included the column.
DROP INDEX public.games_account_kid_created_idx;
CREATE INDEX games_account_created_idx ON public.games USING btree (account_id, created_at DESC);

-- 4. The column and its cascade.
ALTER TABLE public.games DROP CONSTRAINT games_kid_id_fkey;
ALTER TABLE public.games DROP COLUMN kid_id;

-- reverse:
-- The dropped values are not restored (the column comes back empty); the
-- sharing rows written in step 1 stay, so no kid loses a game.
-- ALTER TABLE public.games ADD COLUMN kid_id uuid;
-- ALTER TABLE public.games
--   ADD CONSTRAINT games_kid_id_fkey FOREIGN KEY (kid_id) REFERENCES public.kids(id) ON DELETE CASCADE;
-- DROP INDEX public.games_account_created_idx;
-- CREATE INDEX games_account_kid_created_idx ON public.games USING btree (account_id, kid_id, created_at DESC);
-- ALTER TABLE public.games DROP CONSTRAINT games_system_row_check;
-- ALTER TABLE public.games ADD CONSTRAINT games_system_row_check CHECK (
--   ((is_system = true) AND (account_id IS NULL) AND (kid_id IS NULL) AND (system_key IS NOT NULL))
--   OR ((is_system = false) AND (account_id IS NOT NULL) AND (system_key IS NULL))
-- );
