-- Calls: end-to-end encrypted audio calls between a family's devices.
--
-- A call runs from one client (an Orb, or the browser or app a parent calls
-- from) to another paired device. The platform only does the signalling: who
-- may call whom, who rings, who answered. Audio goes through the rtc server
-- as frames the two ends encrypt themselves.
--
-- What the server can see: which client called which, when, for how long and
-- how it ended. What it cannot: the call key. sealed_call_key is the key the
-- caller made, sealed so that only the ends can open it (enc:v1:k1: under the
-- family key for now), kept only while the call is live.
--
--   calls        one row per call
--   call_rings   one row per device asked to ring (one today, several later)
--
-- Both ends hear about every change through the channel they keep open
-- anyway: a `call` event on device_events, addressed to the device, with no
-- content. The device then reads GET /api/calls/current.
--
-- A device takes calls only if it said so itself (can_take_calls), so one
-- with older software is never rung.
--
-- platform_config 'calls' is the switch; it starts off.

ALTER TABLE public.authorized_clients
  ADD COLUMN can_take_calls boolean DEFAULT false NOT NULL;
COMMENT ON COLUMN public.authorized_clients.can_take_calls IS
  'Dodi devices: set by the device itself when calls are switched on there. Only such a device is offered as a call target.';

CREATE TABLE public.calls (
  id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
  caller_account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  callee_account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  caller_client_id uuid NOT NULL,
  status text DEFAULT 'ringing' NOT NULL,
  sealed_call_key text,
  has_ai_voice boolean DEFAULT false NOT NULL,
  answered_by_client_id uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  answered_at timestamp with time zone,
  ended_at timestamp with time zone,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT calls_status_check
    CHECK (status IN ('ringing', 'answered', 'declined', 'missed', 'cancelled', 'ended')),
  CONSTRAINT calls_sealed_call_key_check
    CHECK (sealed_call_key IS NULL OR (starts_with(sealed_call_key, 'enc:v1:') AND char_length(sealed_call_key) <= 400)),
  CONSTRAINT calls_key_only_while_live_check
    CHECK (status IN ('ringing', 'answered') OR sealed_call_key IS NULL),
  CONSTRAINT calls_caller_client_fkey FOREIGN KEY (caller_client_id, caller_account_id)
    REFERENCES public.authorized_clients (id, account_id) ON DELETE CASCADE,
  CONSTRAINT calls_answered_by_client_fkey FOREIGN KEY (answered_by_client_id, callee_account_id)
    REFERENCES public.authorized_clients (id, account_id) ON DELETE CASCADE
);

CREATE INDEX calls_callee_account_created_idx ON public.calls (callee_account_id, created_at);
CREATE INDEX calls_live_created_idx ON public.calls (created_at) WHERE status IN ('ringing', 'answered');
-- A client places one call at a time.
CREATE UNIQUE INDEX calls_one_live_per_caller_key ON public.calls (caller_client_id)
  WHERE status IN ('ringing', 'answered');

CREATE TRIGGER calls_updated_at
  BEFORE UPDATE ON public.calls
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.calls ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can view own calls" ON public.calls
  FOR SELECT USING (app.current_account_id() IN (caller_account_id, callee_account_id));
CREATE POLICY "Users can place calls from own account" ON public.calls
  FOR INSERT WITH CHECK (app.current_account_id() = caller_account_id);
CREATE POLICY "Users can update own calls" ON public.calls
  FOR UPDATE USING (app.current_account_id() IN (caller_account_id, callee_account_id))
  WITH CHECK (app.current_account_id() IN (caller_account_id, callee_account_id));

COMMENT ON TABLE public.calls IS
  'One row per call between two clients. Metadata only: the audio never reaches the platform, and the call key is sealed for the two ends.';
COMMENT ON COLUMN public.calls.id IS 'Also the room name on the rtc server.';
COMMENT ON COLUMN public.calls.callee_account_id IS
  'Equal to caller_account_id for a call inside a family; a second column because calls between friends span two.';
COMMENT ON COLUMN public.calls.caller_client_id IS
  'The authorized_clients row that placed the call: an Orb, or the browser or app a parent calls from.';
COMMENT ON COLUMN public.calls.sealed_call_key IS
  'The call key, sealed by the caller for the ends (enc:v1). NULL once the call is over. Server cannot open it.';
COMMENT ON COLUMN public.calls.has_ai_voice IS 'Whether dodi takes part in the call. Not used yet.';
COMMENT ON COLUMN public.calls.created_at IS 'When ringing started.';

CREATE TABLE public.call_rings (
  id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
  call_id uuid NOT NULL REFERENCES public.calls(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  client_id uuid NOT NULL,
  status text DEFAULT 'ringing' NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT call_rings_status_check
    CHECK (status IN ('ringing', 'answered', 'declined', 'unavailable', 'stopped')),
  CONSTRAINT call_rings_call_client_key UNIQUE (call_id, client_id),
  CONSTRAINT call_rings_client_fkey FOREIGN KEY (client_id, account_id)
    REFERENCES public.authorized_clients (id, account_id) ON DELETE CASCADE
);

-- A device rings for, or is in, one call at a time.
CREATE UNIQUE INDEX call_rings_one_live_per_client_key ON public.call_rings (client_id)
  WHERE status IN ('ringing', 'answered');

CREATE TRIGGER call_rings_updated_at
  BEFORE UPDATE ON public.call_rings
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.call_rings ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can view own call rings" ON public.call_rings
  FOR SELECT USING (app.current_account_id() = account_id);
CREATE POLICY "Users can create call rings for own account" ON public.call_rings
  FOR INSERT WITH CHECK (app.current_account_id() = account_id);
CREATE POLICY "Users can update own call rings" ON public.call_rings
  FOR UPDATE USING (app.current_account_id() = account_id)
  WITH CHECK (app.current_account_id() = account_id);

COMMENT ON TABLE public.call_rings IS
  'One row per device asked to ring for a call, and what became of it there.';
COMMENT ON COLUMN public.call_rings.status IS
  'ringing | answered (this device took the call) | declined | unavailable (the device could not ring, e.g. night mode) | stopped (the call ended, or another device answered).';

-- Tell the called device about a new ring and about its end, and the caller
-- about everything that happens to the call.
CREATE FUNCTION public.announce_call_ring_change() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  PERFORM app.announce_device_event('call', NEW.account_id, jsonb_build_object('client_id', NEW.client_id));
  RETURN NULL;
END;
$$;

CREATE FUNCTION public.announce_call_change() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  PERFORM app.announce_device_event('call', NEW.caller_account_id, jsonb_build_object('client_id', NEW.caller_client_id));
  RETURN NULL;
END;
$$;

CREATE TRIGGER call_rings_announce_insert AFTER INSERT ON public.call_rings
  FOR EACH ROW EXECUTE FUNCTION public.announce_call_ring_change();
CREATE TRIGGER call_rings_announce_update AFTER UPDATE ON public.call_rings
  FOR EACH ROW WHEN (NEW.status IS DISTINCT FROM OLD.status)
  EXECUTE FUNCTION public.announce_call_ring_change();
CREATE TRIGGER calls_announce AFTER UPDATE ON public.calls
  FOR EACH ROW WHEN (NEW.status IS DISTINCT FROM OLD.status)
  EXECUTE FUNCTION public.announce_call_change();

INSERT INTO public.platform_config (key, value)
  VALUES ('calls', '{"is_enabled": false}')
  ON CONFLICT (key) DO NOTHING;

-- reverse:
-- DELETE FROM public.platform_config WHERE key = 'calls';
-- DROP TABLE public.call_rings;
-- DROP TABLE public.calls;
-- DROP FUNCTION public.announce_call_ring_change();
-- DROP FUNCTION public.announce_call_change();
-- ALTER TABLE public.authorized_clients DROP COLUMN can_take_calls;
