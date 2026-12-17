-- Versions for the two records several devices write: a day's conversation
-- (transcripts.content_enc) and the kid's dossier (kids.memory).
--
-- Both are whole documents sealed on a device, so a write replaces the stored
-- one. With a tablet, the robot and the explorer talking to the same kid, the
-- later write used to erase what the earlier one added. A writer now names the
-- version it read; a write based on an older one is refused and the client
-- merges (conversation) or starts over (dossier).
--
-- Triggers bump the versions, so no write path can forget to. They only react
-- to the sealed document itself: marking a day processed or renaming a kid
-- changes no version.

ALTER TABLE public.transcripts ADD COLUMN version integer DEFAULT 1 NOT NULL;
ALTER TABLE public.kids ADD COLUMN memory_version integer DEFAULT 1 NOT NULL;

CREATE FUNCTION public.bump_transcript_version() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  NEW.version := OLD.version + 1;
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.bump_kid_memory_version() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  NEW.memory_version := OLD.memory_version + 1;
  RETURN NEW;
END;
$$;

CREATE TRIGGER transcripts_bump_version BEFORE UPDATE ON public.transcripts
  FOR EACH ROW WHEN (OLD.content_enc IS DISTINCT FROM NEW.content_enc)
  EXECUTE FUNCTION public.bump_transcript_version();

CREATE TRIGGER kids_bump_memory_version BEFORE UPDATE ON public.kids
  FOR EACH ROW WHEN (OLD.memory IS DISTINCT FROM NEW.memory)
  EXECUTE FUNCTION public.bump_kid_memory_version();

COMMENT ON COLUMN public.transcripts.version IS
  'Grows with every change of content_enc (trigger). A writer names the version it read; a stale one is refused.';
COMMENT ON COLUMN public.kids.memory_version IS
  'Grows with every change of memory (trigger). A writer names the version it read; a stale one is refused.';

-- reverse:
-- DROP TRIGGER kids_bump_memory_version ON public.kids;
-- DROP TRIGGER transcripts_bump_version ON public.transcripts;
-- DROP FUNCTION public.bump_kid_memory_version();
-- DROP FUNCTION public.bump_transcript_version();
-- ALTER TABLE public.kids DROP COLUMN memory_version;
-- ALTER TABLE public.transcripts DROP COLUMN version;
