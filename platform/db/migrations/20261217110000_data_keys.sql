-- Data keys: every kid and every persona gets a key of its own.
--
-- The family's vault key (label k1) opens everything. A device that is carried
-- around must not hold it, so a kid's data is sealed under that kid's key and a
-- persona's document under the persona's. Each data key is stored sealed under
-- the vault key (key_enc), so passwords, recovery and members are unaffected.
-- A grant is a persona's key sealed under a kid's key: the document exists
-- once, whoever uses it.
--
-- Labels are plaintext (enc:v1:<keyId>:…), so the database can refuse a value
-- sealed under the wrong key without reading it. Triggers do that for every
-- table, so no write path can forget to: SQLSTATE DK001 = sealed under another
-- key than the current one, DK002 = a kid's companion uses a persona whose key
-- was not granted to the kid.
--
-- Re-sealing existing values changes no content, so it must not touch
-- updated_at (lists sort by it) or the versions of 20261217100000. The
-- conversion sets app.is_resealing for its transaction.

ALTER TABLE public.personas ADD CONSTRAINT personas_id_account_id_key UNIQUE (id, account_id);

CREATE TABLE public.data_keys (
  id text NOT NULL PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  kind text NOT NULL,
  kid_id uuid,
  persona_id uuid,
  key_enc text NOT NULL,
  is_current boolean DEFAULT true NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT data_keys_kind_check CHECK (
    (kind = 'kid' AND kid_id IS NOT NULL AND persona_id IS NULL)
    OR (kind = 'persona' AND persona_id IS NOT NULL AND kid_id IS NULL)
  ),
  CONSTRAINT data_keys_id_format_check CHECK (id ~ '^(kid|persona)-[A-Za-z0-9_-]{8,40}$' AND starts_with(id, kind || '-')),
  CONSTRAINT data_keys_key_enc_check CHECK (starts_with(key_enc, 'enc:v1:k1:') AND char_length(key_enc) <= 2000),
  CONSTRAINT data_keys_kid_account_fkey FOREIGN KEY (kid_id, account_id)
    REFERENCES public.kids(id, account_id) ON DELETE CASCADE,
  CONSTRAINT data_keys_persona_account_fkey FOREIGN KEY (persona_id, account_id)
    REFERENCES public.personas(id, account_id) ON DELETE CASCADE,
  CONSTRAINT data_keys_id_account_id_key UNIQUE (id, account_id)
);

CREATE INDEX data_keys_account_id_idx ON public.data_keys (account_id);
CREATE UNIQUE INDEX data_keys_current_kid_key ON public.data_keys (kid_id) WHERE is_current AND kid_id IS NOT NULL;
CREATE UNIQUE INDEX data_keys_current_persona_key ON public.data_keys (persona_id) WHERE is_current AND persona_id IS NOT NULL;

CREATE TABLE public.data_key_grants (
  key_id text NOT NULL,
  kid_id uuid NOT NULL,
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  key_enc text NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  PRIMARY KEY (key_id, kid_id),
  CONSTRAINT data_key_grants_key_enc_check CHECK (starts_with(key_enc, 'enc:v1:kid-') AND char_length(key_enc) <= 2000),
  CONSTRAINT data_key_grants_key_account_fkey FOREIGN KEY (key_id, account_id)
    REFERENCES public.data_keys(id, account_id) ON DELETE CASCADE,
  CONSTRAINT data_key_grants_kid_account_fkey FOREIGN KEY (kid_id, account_id)
    REFERENCES public.kids(id, account_id) ON DELETE CASCADE
);

CREATE INDEX data_key_grants_kid_id_idx ON public.data_key_grants (kid_id);

ALTER TABLE public.data_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.data_key_grants ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can view own data keys" ON public.data_keys
  FOR SELECT USING (app.current_account_id() = account_id);
CREATE POLICY "Users can create data keys for own account" ON public.data_keys
  FOR INSERT WITH CHECK (app.current_account_id() = account_id);
CREATE POLICY "Users can update own data keys" ON public.data_keys
  FOR UPDATE USING (app.current_account_id() = account_id);
CREATE POLICY "Users can delete own data keys" ON public.data_keys
  FOR DELETE USING (app.current_account_id() = account_id);

CREATE POLICY "Users can view own data key grants" ON public.data_key_grants
  FOR SELECT USING (app.current_account_id() = account_id);
CREATE POLICY "Users can create data key grants for own account" ON public.data_key_grants
  FOR INSERT WITH CHECK (app.current_account_id() = account_id);
CREATE POLICY "Users can update own data key grants" ON public.data_key_grants
  FOR UPDATE USING (app.current_account_id() = account_id);
CREATE POLICY "Users can delete own data key grants" ON public.data_key_grants
  FOR DELETE USING (app.current_account_id() = account_id);

COMMENT ON TABLE public.data_keys IS
  'A kid''s or persona''s own key, sealed under the family''s vault key. Server cannot open it.';
COMMENT ON COLUMN public.data_keys.id IS
  'The label values sealed under this key carry (enc:v1:<id>:…).';
COMMENT ON COLUMN public.data_keys.is_current IS
  'New values are sealed under the current key. A replaced one stays until nothing carries its label.';
COMMENT ON TABLE public.data_key_grants IS
  'A persona''s key sealed under a kid''s key, for the kid''s own devices. Server cannot open it.';

-- The platform tells clients whether to create data keys (and convert what
-- exists). Off until the apps that can read them are released.
INSERT INTO public.platform_config (key, value) VALUES ('data_keys', '{"is_enabled": false}')
ON CONFLICT (key) DO NOTHING;

-- ----- Guards ---------------------------------------------------------------

CREATE FUNCTION app.is_resealing() RETURNS boolean
    LANGUAGE sql STABLE
    AS $$ SELECT coalesce(current_setting('app.is_resealing', true), '') = 'on' $$;
GRANT EXECUTE ON FUNCTION app.is_resealing() TO dodi_app, dodi_service;

/* Raises DK001 unless every given value is sealed under `p_key_id` (NULL = no key yet: anything goes). */
CREATE FUNCTION app.assert_sealed_under(p_key_id text, VARIADIC p_values text[]) RETURNS void
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE
  v text;
BEGIN
  IF p_key_id IS NULL THEN RETURN; END IF;
  FOREACH v IN ARRAY p_values LOOP
    IF v IS NOT NULL AND NOT starts_with(v, 'enc:v1:' || p_key_id || ':') THEN
      RAISE EXCEPTION 'value is not sealed under the current key' USING ERRCODE = 'DK001';
    END IF;
  END LOOP;
END;
$$;
GRANT EXECUTE ON FUNCTION app.assert_sealed_under(text, text[]) TO dodi_app, dodi_service;

/* The label a kid's new values must carry. Reads past RLS: the guards must hold for every role. */
CREATE FUNCTION app.current_kid_key_id(p_kid_id uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$ SELECT id FROM public.data_keys WHERE kid_id = p_kid_id AND is_current $$;
CREATE FUNCTION app.current_persona_key_id(p_persona_id uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$ SELECT id FROM public.data_keys WHERE persona_id = p_persona_id AND is_current $$;
REVOKE ALL ON FUNCTION app.current_kid_key_id(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.current_persona_key_id(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.current_kid_key_id(uuid) TO dodi_app, dodi_service;
GRANT EXECUTE ON FUNCTION app.current_persona_key_id(uuid) TO dodi_app, dodi_service;

/*
 * Only values that change are checked, so an unconverted row can still be
 * updated in its other columns.
 */
CREATE FUNCTION public.guard_kid_sealing() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  k text;
BEGIN
  IF TG_TABLE_NAME = 'kids' THEN
    k := app.current_kid_key_id(NEW.id);
    PERFORM app.assert_sealed_under(k,
      CASE WHEN NEW.display_name IS DISTINCT FROM OLD.display_name THEN NEW.display_name END,
      CASE WHEN NEW.birthdate IS DISTINCT FROM OLD.birthdate THEN NEW.birthdate END,
      CASE WHEN NEW.parent_notes IS DISTINCT FROM OLD.parent_notes THEN NEW.parent_notes END,
      CASE WHEN NEW.memory IS DISTINCT FROM OLD.memory THEN NEW.memory END,
      CASE WHEN NEW.avatar_config IS DISTINCT FROM OLD.avatar_config THEN NEW.avatar_config END,
      CASE WHEN NEW.avatar_pin IS DISTINCT FROM OLD.avatar_pin THEN NEW.avatar_pin END,
      CASE WHEN NEW.unlocked_assets_enc IS DISTINCT FROM OLD.unlocked_assets_enc THEN NEW.unlocked_assets_enc END,
      CASE WHEN NEW.friend_secret_keys IS DISTINCT FROM OLD.friend_secret_keys THEN NEW.friend_secret_keys END,
      CASE WHEN NEW.date_preferences->>'timeZoneEnc' IS DISTINCT FROM OLD.date_preferences->>'timeZoneEnc'
        THEN NEW.date_preferences->>'timeZoneEnc' END);
  ELSIF TG_TABLE_NAME = 'companions' THEN
    k := app.current_kid_key_id(NEW.kid_id);
    PERFORM app.assert_sealed_under(k,
      CASE WHEN TG_OP = 'INSERT' OR NEW.name_enc IS DISTINCT FROM OLD.name_enc THEN NEW.name_enc END,
      CASE WHEN TG_OP = 'INSERT' OR NEW.look_enc IS DISTINCT FROM OLD.look_enc THEN NEW.look_enc END);
    IF k IS NOT NULL AND NEW.persona_id IS NOT NULL
       AND (TG_OP = 'INSERT' OR NEW.persona_id IS DISTINCT FROM OLD.persona_id)
       AND app.current_persona_key_id(NEW.persona_id) IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.data_key_grants g
         WHERE g.kid_id = NEW.kid_id
           AND g.key_id = app.current_persona_key_id(NEW.persona_id)
           AND starts_with(g.key_enc, 'enc:v1:' || k || ':')
       )
    THEN
      RAISE EXCEPTION 'the persona''s key is not granted to this kid' USING ERRCODE = 'DK002';
    END IF;
  ELSIF TG_TABLE_NAME = 'custom_tricks' THEN
    SELECT app.current_kid_key_id(c.kid_id) INTO k FROM public.companions c WHERE c.id = NEW.companion_id;
    PERFORM app.assert_sealed_under(k, NEW.trick_enc);
  ELSIF TG_TABLE_NAME = 'game_snapshots' THEN
    -- A received snapshot is an envelope to the kid's friend key, not a vault value.
    IF NEW.origin <> 'received' AND (TG_OP = 'INSERT' OR NEW.info_enc IS DISTINCT FROM OLD.info_enc
        OR NEW.payload_enc IS DISTINCT FROM OLD.payload_enc) THEN
      PERFORM app.assert_sealed_under(app.current_kid_key_id(NEW.kid_id),
        CASE WHEN TG_OP = 'INSERT' OR NEW.info_enc IS DISTINCT FROM OLD.info_enc THEN NEW.info_enc END,
        CASE WHEN TG_OP = 'INSERT' OR NEW.payload_enc IS DISTINCT FROM OLD.payload_enc THEN NEW.payload_enc END);
    END IF;
  ELSIF TG_TABLE_NAME = 'friendships' THEN
    IF TG_OP = 'INSERT' OR NEW.nickname IS DISTINCT FROM OLD.nickname THEN
      PERFORM app.assert_sealed_under(app.current_kid_key_id(NEW.requester_kid_id), NEW.nickname);
    END IF;
  ELSE -- transcripts, transcript_entries, memories
    IF TG_OP = 'INSERT' OR NEW.content_enc IS DISTINCT FROM OLD.content_enc THEN
      PERFORM app.assert_sealed_under(app.current_kid_key_id(NEW.kid_id), NEW.content_enc);
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.guard_persona_sealing() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  PERFORM app.assert_sealed_under(app.current_persona_key_id(NEW.id),
    CASE WHEN NEW.name IS DISTINCT FROM OLD.name THEN NEW.name END,
    CASE WHEN NEW.soul IS DISTINCT FROM OLD.soul THEN NEW.soul END);
  RETURN NEW;
END;
$$;

CREATE TRIGGER kids_guard_sealing BEFORE UPDATE ON public.kids
  FOR EACH ROW EXECUTE FUNCTION public.guard_kid_sealing();
CREATE TRIGGER companions_guard_sealing BEFORE INSERT OR UPDATE ON public.companions
  FOR EACH ROW EXECUTE FUNCTION public.guard_kid_sealing();
CREATE TRIGGER custom_tricks_guard_sealing BEFORE INSERT OR UPDATE ON public.custom_tricks
  FOR EACH ROW EXECUTE FUNCTION public.guard_kid_sealing();
CREATE TRIGGER transcripts_guard_sealing BEFORE INSERT OR UPDATE ON public.transcripts
  FOR EACH ROW EXECUTE FUNCTION public.guard_kid_sealing();
CREATE TRIGGER transcript_entries_guard_sealing BEFORE INSERT OR UPDATE ON public.transcript_entries
  FOR EACH ROW EXECUTE FUNCTION public.guard_kid_sealing();
CREATE TRIGGER memories_guard_sealing BEFORE INSERT OR UPDATE ON public.memories
  FOR EACH ROW EXECUTE FUNCTION public.guard_kid_sealing();
CREATE TRIGGER game_snapshots_guard_sealing BEFORE INSERT OR UPDATE ON public.game_snapshots
  FOR EACH ROW EXECUTE FUNCTION public.guard_kid_sealing();
CREATE TRIGGER friendships_guard_sealing BEFORE INSERT OR UPDATE ON public.friendships
  FOR EACH ROW EXECUTE FUNCTION public.guard_kid_sealing();
CREATE TRIGGER personas_guard_sealing BEFORE UPDATE ON public.personas
  FOR EACH ROW EXECUTE FUNCTION public.guard_persona_sealing();

-- ----- Re-sealing leaves timestamps and versions alone -------------------------

CREATE OR REPLACE FUNCTION public.handle_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
  if not app.is_resealing() then
    new.updated_at = now();
  end if;
  return new;
end;
$$;

DROP TRIGGER transcripts_bump_version ON public.transcripts;
CREATE TRIGGER transcripts_bump_version BEFORE UPDATE ON public.transcripts
  FOR EACH ROW WHEN (OLD.content_enc IS DISTINCT FROM NEW.content_enc AND NOT app.is_resealing())
  EXECUTE FUNCTION public.bump_transcript_version();
DROP TRIGGER kids_bump_memory_version ON public.kids;
CREATE TRIGGER kids_bump_memory_version BEFORE UPDATE ON public.kids
  FOR EACH ROW WHEN (OLD.memory IS DISTINCT FROM NEW.memory AND NOT app.is_resealing())
  EXECUTE FUNCTION public.bump_kid_memory_version();

-- reverse:
-- DROP TRIGGER kids_bump_memory_version ON public.kids;
-- CREATE TRIGGER kids_bump_memory_version BEFORE UPDATE ON public.kids
--   FOR EACH ROW WHEN (OLD.memory IS DISTINCT FROM NEW.memory)
--   EXECUTE FUNCTION public.bump_kid_memory_version();
-- DROP TRIGGER transcripts_bump_version ON public.transcripts;
-- CREATE TRIGGER transcripts_bump_version BEFORE UPDATE ON public.transcripts
--   FOR EACH ROW WHEN (OLD.content_enc IS DISTINCT FROM NEW.content_enc)
--   EXECUTE FUNCTION public.bump_transcript_version();
-- CREATE OR REPLACE FUNCTION public.handle_updated_at() RETURNS trigger
--     LANGUAGE plpgsql
--     AS $$
-- begin
--   new.updated_at = now();
--   return new;
-- end;
-- $$;
-- DROP TRIGGER personas_guard_sealing ON public.personas;
-- DROP TRIGGER friendships_guard_sealing ON public.friendships;
-- DROP TRIGGER game_snapshots_guard_sealing ON public.game_snapshots;
-- DROP TRIGGER memories_guard_sealing ON public.memories;
-- DROP TRIGGER transcript_entries_guard_sealing ON public.transcript_entries;
-- DROP TRIGGER transcripts_guard_sealing ON public.transcripts;
-- DROP TRIGGER custom_tricks_guard_sealing ON public.custom_tricks;
-- DROP TRIGGER companions_guard_sealing ON public.companions;
-- DROP TRIGGER kids_guard_sealing ON public.kids;
-- DROP FUNCTION public.guard_persona_sealing();
-- DROP FUNCTION public.guard_kid_sealing();
-- DROP FUNCTION app.current_persona_key_id(uuid);
-- DROP FUNCTION app.current_kid_key_id(uuid);
-- DROP FUNCTION app.assert_sealed_under(text, text[]);
-- DROP FUNCTION app.is_resealing();
-- DELETE FROM public.platform_config WHERE key = 'data_keys';
-- DROP TABLE public.data_key_grants;
-- DROP TABLE public.data_keys;
-- ALTER TABLE public.personas DROP CONSTRAINT personas_id_account_id_key;
