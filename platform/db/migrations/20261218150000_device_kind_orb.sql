-- The device kind 'globe' becomes 'orb'.
--
-- The product names are dodi Orb (firmware: dodi-orb; the device with a round screen that
-- stays at home and holds the family's key) and dodi Explorer (the screen-free
-- dodi). The name is part of the pairing proof (docs/device-protocol.md), so a
-- device and the app must agree on it when they pair: an Orb needs the firmware
-- that says 'orb' to be paired after this. A device that is already paired
-- keeps working, its row is renamed here.

DROP TRIGGER authorized_clients_announce ON public.authorized_clients;

ALTER TABLE public.authorized_clients
  DROP CONSTRAINT authorized_clients_kind_check,
  DROP CONSTRAINT authorized_clients_paired_sign_key_check,
  DROP CONSTRAINT authorized_clients_provider_keys_check;
ALTER TABLE public.device_setups
  DROP CONSTRAINT device_setups_kind_check;

UPDATE public.authorized_clients SET kind = 'orb' WHERE kind = 'globe';
UPDATE public.device_setups SET kind = 'orb' WHERE kind = 'globe';
UPDATE public.platform_config
  SET value = replace(value::text, '"globe"', '"orb"')::jsonb
  WHERE key = 'device_pairing';

ALTER TABLE public.authorized_clients
  ADD CONSTRAINT authorized_clients_kind_check CHECK (kind IN ('browser', 'app', 'orb', 'explorer', 'agent')),
  ADD CONSTRAINT authorized_clients_paired_sign_key_check CHECK (
    kind NOT IN ('orb', 'explorer', 'agent') OR sign_public_key IS NOT NULL
  ),
  ADD CONSTRAINT authorized_clients_provider_keys_check CHECK (
    provider_keys_sealed IS NULL OR (kind IN ('agent', 'orb') AND char_length(provider_keys_sealed) <= 20000)
  );
ALTER TABLE public.device_setups
  ADD CONSTRAINT device_setups_kind_check CHECK (kind IN ('orb', 'explorer'));

CREATE TRIGGER authorized_clients_announce AFTER UPDATE ON public.authorized_clients
  FOR EACH ROW WHEN (
    NEW.kind IN ('orb', 'explorer')
    AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.kid_key_wrap IS DISTINCT FROM OLD.kid_key_wrap)
  ) EXECUTE FUNCTION public.announce_client_change();

COMMENT ON TABLE public.authorized_clients IS
  'Everything that can open the family vault (holds an entry in accounts.vault_keys.deviceWraps, joined by device_id): browsers, the app, the orb, agents.';
COMMENT ON COLUMN public.authorized_clients.user_id IS
  'Browsers and apps: the login whose device it is. NULL for the orb and agents.';
COMMENT ON COLUMN public.authorized_clients.kind IS
  'browser | app (signed in, registered when adding its own wrap) | orb (dodi Orb) | explorer (screen-free dodi; both paired via device_setups) | agent (paired via enroll/claim/activate; scoped).';
COMMENT ON COLUMN public.authorized_clients.trust_enc IS
  'Orb/explorer: enc:v1 sealed DeviceTrustRecord (the public key the parent''s app verified and the family''s proof key). Server cannot open it.';
COMMENT ON TABLE public.authorized_client_kids IS
  'The kids a paired device (orb, explorer) may reach. is_default = the one it was set up for.';

-- reverse:
-- DROP TRIGGER authorized_clients_announce ON public.authorized_clients;
-- ALTER TABLE public.authorized_clients
--   DROP CONSTRAINT authorized_clients_kind_check,
--   DROP CONSTRAINT authorized_clients_paired_sign_key_check,
--   DROP CONSTRAINT authorized_clients_provider_keys_check;
-- ALTER TABLE public.device_setups
--   DROP CONSTRAINT device_setups_kind_check;
-- UPDATE public.authorized_clients SET kind = 'globe' WHERE kind = 'orb';
-- UPDATE public.device_setups SET kind = 'globe' WHERE kind = 'orb';
-- UPDATE public.platform_config
--   SET value = replace(value::text, '"orb"', '"globe"')::jsonb
--   WHERE key = 'device_pairing';
-- ALTER TABLE public.authorized_clients
--   ADD CONSTRAINT authorized_clients_kind_check CHECK (kind IN ('browser', 'app', 'globe', 'explorer', 'agent')),
--   ADD CONSTRAINT authorized_clients_paired_sign_key_check CHECK (
--     kind NOT IN ('globe', 'explorer', 'agent') OR sign_public_key IS NOT NULL
--   ),
--   ADD CONSTRAINT authorized_clients_provider_keys_check CHECK (
--     provider_keys_sealed IS NULL OR (kind IN ('agent', 'globe') AND char_length(provider_keys_sealed) <= 20000)
--   );
-- ALTER TABLE public.device_setups
--   ADD CONSTRAINT device_setups_kind_check CHECK (kind IN ('globe', 'explorer'));
-- CREATE TRIGGER authorized_clients_announce AFTER UPDATE ON public.authorized_clients
--   FOR EACH ROW WHEN (
--     NEW.kind IN ('globe', 'explorer')
--     AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.kid_key_wrap IS DISTINCT FROM OLD.kid_key_wrap)
--   ) EXECUTE FUNCTION public.announce_client_change();
-- COMMENT ON TABLE public.authorized_clients IS
--   'Everything that can open the family vault (holds an entry in accounts.vault_keys.deviceWraps, joined by device_id): browsers, the app, the globe, agents.';
-- COMMENT ON COLUMN public.authorized_clients.user_id IS
--   'Browsers and apps: the login whose device it is. NULL for the globe and agents.';
-- COMMENT ON COLUMN public.authorized_clients.kind IS
--   'browser | app (signed in, registered when adding its own wrap) | globe (dodi-bot) | explorer (screen-free dodi; both paired via device_setups) | agent (paired via enroll/claim/activate; scoped).';
-- COMMENT ON COLUMN public.authorized_clients.trust_enc IS
--   'Globe/explorer: enc:v1 sealed DeviceTrustRecord (the public key the parent''s app verified and the family''s proof key). Server cannot open it.';
-- COMMENT ON TABLE public.authorized_client_kids IS
--   'The kids a paired device (globe, explorer) may reach. is_default = the one it was set up for.';
