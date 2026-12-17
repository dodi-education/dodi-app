-- Tell dodi devices at once when something about them or their child changed,
-- instead of letting them find out at the next conversation.
--
-- Triggers announce it on the channel `device_events` (LISTEN/NOTIFY); the
-- platform passes it on to the devices that keep a connection open
-- (GET /api/authorized-clients/self/events). The payload says whom it concerns
-- and what kind of change it was, never what changed:
--
--   { account_id, client_id?, kid_id?, persona_id?, type }
--   type  unpaired         the device was removed
--         context_changed  its child, its child's companion or persona, its key
--                          or the kids it may reach: load the context again
--
-- Re-sealing (app.is_resealing) changes no content. The new key itself is
-- announced by the device's own row.

CREATE FUNCTION app.announce_device_event(p_type text, p_account_id uuid, p_about jsonb) RETURNS void
    LANGUAGE sql VOLATILE
    SET search_path TO ''
    AS $$ SELECT pg_catalog.pg_notify('device_events', (p_about || jsonb_build_object('type', p_type, 'account_id', p_account_id))::text) $$;
GRANT EXECUTE ON FUNCTION app.announce_device_event(text, uuid, jsonb) TO dodi_app, dodi_service;

CREATE FUNCTION public.announce_client_change() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  PERFORM app.announce_device_event(
    CASE WHEN NEW.status = 'revoked' THEN 'unpaired' ELSE 'context_changed' END,
    NEW.account_id, jsonb_build_object('client_id', NEW.id));
  RETURN NULL;
END;
$$;

CREATE FUNCTION public.announce_client_kids_change() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  PERFORM app.announce_device_event('context_changed', coalesce(NEW.account_id, OLD.account_id),
    jsonb_build_object('client_id', coalesce(NEW.client_id, OLD.client_id)));
  RETURN NULL;
END;
$$;

CREATE FUNCTION public.announce_kid_change() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  IF NOT app.is_resealing() THEN
    PERFORM app.announce_device_event('context_changed', NEW.account_id, jsonb_build_object('kid_id', NEW.id));
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION public.announce_companion_change() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  IF NOT app.is_resealing() THEN
    PERFORM app.announce_device_event('context_changed', NEW.account_id, jsonb_build_object('kid_id', NEW.kid_id));
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION public.announce_persona_change() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  IF NEW.account_id IS NOT NULL AND NOT app.is_resealing() THEN
    PERFORM app.announce_device_event('context_changed', NEW.account_id, jsonb_build_object('kid_id', used.kid_id))
      FROM (SELECT DISTINCT c.kid_id FROM public.companions c WHERE c.persona_id = NEW.id) AS used;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER authorized_clients_announce AFTER UPDATE ON public.authorized_clients
  FOR EACH ROW WHEN (
    NEW.kind IN ('robot', 'explorer')
    AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.kid_key_wrap IS DISTINCT FROM OLD.kid_key_wrap)
  ) EXECUTE FUNCTION public.announce_client_change();
CREATE TRIGGER authorized_client_kids_announce AFTER INSERT OR DELETE ON public.authorized_client_kids
  FOR EACH ROW EXECUTE FUNCTION public.announce_client_kids_change();
-- What a conversation is made of. A device that wrote the memory itself is told
-- as well; it sees the version it already has.
CREATE TRIGGER kids_announce AFTER UPDATE ON public.kids
  FOR EACH ROW WHEN (
    NEW.display_name IS DISTINCT FROM OLD.display_name
    OR NEW.birthdate IS DISTINCT FROM OLD.birthdate
    OR NEW.language IS DISTINCT FROM OLD.language
    OR NEW.parent_notes IS DISTINCT FROM OLD.parent_notes
    OR NEW.memory IS DISTINCT FROM OLD.memory
    OR NEW.date_preferences IS DISTINCT FROM OLD.date_preferences
    OR NEW.active_companion_id IS DISTINCT FROM OLD.active_companion_id
  ) EXECUTE FUNCTION public.announce_kid_change();
CREATE TRIGGER companions_announce AFTER UPDATE ON public.companions
  FOR EACH ROW WHEN (
    NEW.persona_id IS DISTINCT FROM OLD.persona_id OR NEW.name_enc IS DISTINCT FROM OLD.name_enc
  ) EXECUTE FUNCTION public.announce_companion_change();
CREATE TRIGGER personas_announce AFTER UPDATE ON public.personas
  FOR EACH ROW WHEN (NEW.name IS DISTINCT FROM OLD.name OR NEW.soul IS DISTINCT FROM OLD.soul)
  EXECUTE FUNCTION public.announce_persona_change();

-- reverse:
-- DROP TRIGGER personas_announce ON public.personas;
-- DROP TRIGGER companions_announce ON public.companions;
-- DROP TRIGGER kids_announce ON public.kids;
-- DROP TRIGGER authorized_client_kids_announce ON public.authorized_client_kids;
-- DROP TRIGGER authorized_clients_announce ON public.authorized_clients;
-- DROP FUNCTION public.announce_persona_change();
-- DROP FUNCTION public.announce_companion_change();
-- DROP FUNCTION public.announce_kid_change();
-- DROP FUNCTION public.announce_client_kids_change();
-- DROP FUNCTION public.announce_client_change();
-- DROP FUNCTION app.announce_device_event(text, uuid, jsonb);
