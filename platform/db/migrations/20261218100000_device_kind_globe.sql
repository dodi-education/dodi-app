-- The device kind 'robot' becomes 'globe'.
--
-- dodi-bot is the globe: the device with a round screen that stays at home and
-- holds the family's key. 'explorer' stays the screen-free dodi. The name is
-- part of the pairing proof (docs/device-protocol.md), so a device and the app
-- must agree on it; no device was paired under the old name with the new flow.

DROP TRIGGER authorized_clients_announce ON public.authorized_clients;

ALTER TABLE public.authorized_clients
  DROP CONSTRAINT authorized_clients_kind_check,
  DROP CONSTRAINT authorized_clients_paired_sign_key_check,
  DROP CONSTRAINT authorized_clients_provider_keys_check;
ALTER TABLE public.device_setups
  DROP CONSTRAINT device_setups_kind_check;

UPDATE public.authorized_clients SET kind = 'globe' WHERE kind = 'robot';
UPDATE public.device_setups SET kind = 'globe' WHERE kind = 'robot';
UPDATE public.platform_config
  SET value = replace(value::text, '"robot"', '"globe"')::jsonb
  WHERE key = 'device_pairing';

ALTER TABLE public.authorized_clients
  ADD CONSTRAINT authorized_clients_kind_check CHECK (kind IN ('browser', 'app', 'globe', 'explorer', 'agent')),
  ADD CONSTRAINT authorized_clients_paired_sign_key_check CHECK (
    kind NOT IN ('globe', 'explorer', 'agent') OR sign_public_key IS NOT NULL
  ),
  ADD CONSTRAINT authorized_clients_provider_keys_check CHECK (
    provider_keys_sealed IS NULL OR (kind IN ('agent', 'globe') AND char_length(provider_keys_sealed) <= 20000)
  );
ALTER TABLE public.device_setups
  ADD CONSTRAINT device_setups_kind_check CHECK (kind IN ('globe', 'explorer'));

CREATE TRIGGER authorized_clients_announce AFTER UPDATE ON public.authorized_clients
  FOR EACH ROW WHEN (
    NEW.kind IN ('globe', 'explorer')
    AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.kid_key_wrap IS DISTINCT FROM OLD.kid_key_wrap)
  ) EXECUTE FUNCTION public.announce_client_change();

COMMENT ON TABLE public.authorized_clients IS
  'Everything that can open the family vault (holds an entry in accounts.vault_keys.deviceWraps, joined by device_id): browsers, the app, the globe, agents.';
COMMENT ON COLUMN public.authorized_clients.user_id IS
  'Browsers and apps: the login whose device it is. NULL for the globe and agents.';
COMMENT ON COLUMN public.authorized_clients.kind IS
  'browser | app (signed in, registered when adding its own wrap) | globe (dodi-bot) | explorer (screen-free dodi; both paired via device_setups) | agent (paired via enroll/claim/activate; scoped).';
COMMENT ON COLUMN public.authorized_clients.trust_enc IS
  'Globe/explorer: enc:v1 sealed DeviceTrustRecord (the public key the parent''s app verified and the family''s proof key). Server cannot open it.';
COMMENT ON TABLE public.authorized_client_kids IS
  'The kids a paired device (globe, explorer) may reach. is_default = the one it was set up for.';

-- reverse:
-- DROP TRIGGER authorized_clients_announce ON public.authorized_clients;
-- ALTER TABLE public.authorized_clients
--   DROP CONSTRAINT authorized_clients_kind_check,
--   DROP CONSTRAINT authorized_clients_paired_sign_key_check,
--   DROP CONSTRAINT authorized_clients_provider_keys_check;
-- ALTER TABLE public.device_setups
--   DROP CONSTRAINT device_setups_kind_check;
-- UPDATE public.authorized_clients SET kind = 'robot' WHERE kind = 'globe';
-- UPDATE public.device_setups SET kind = 'robot' WHERE kind = 'globe';
-- UPDATE public.platform_config
--   SET value = replace(value::text, '"globe"', '"robot"')::jsonb
--   WHERE key = 'device_pairing';
-- ALTER TABLE public.authorized_clients
--   ADD CONSTRAINT authorized_clients_kind_check CHECK (kind IN ('browser', 'app', 'robot', 'explorer', 'agent')),
--   ADD CONSTRAINT authorized_clients_paired_sign_key_check CHECK (
--     kind NOT IN ('robot', 'explorer', 'agent') OR sign_public_key IS NOT NULL
--   ),
--   ADD CONSTRAINT authorized_clients_provider_keys_check CHECK (
--     provider_keys_sealed IS NULL OR (kind IN ('agent', 'robot') AND char_length(provider_keys_sealed) <= 20000)
--   );
-- ALTER TABLE public.device_setups
--   ADD CONSTRAINT device_setups_kind_check CHECK (kind IN ('robot', 'explorer'));
-- CREATE TRIGGER authorized_clients_announce AFTER UPDATE ON public.authorized_clients
--   FOR EACH ROW WHEN (
--     NEW.kind IN ('robot', 'explorer')
--     AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.kid_key_wrap IS DISTINCT FROM OLD.kid_key_wrap)
--   ) EXECUTE FUNCTION public.announce_client_change();
-- COMMENT ON TABLE public.authorized_clients IS
--   'Everything that can open the family vault (holds an entry in accounts.vault_keys.deviceWraps, joined by device_id): browsers, the app, the robot, agents.';
-- COMMENT ON COLUMN public.authorized_clients.user_id IS
--   'Browsers and apps: the login whose device it is. NULL for the robot and agents.';
-- COMMENT ON COLUMN public.authorized_clients.kind IS
--   'browser | app (signed in, registered when adding its own wrap) | robot (dodi-bot) | explorer (screen-free dodi; both paired via device_setups) | agent (paired via enroll/claim/activate; scoped).';
-- COMMENT ON COLUMN public.authorized_clients.trust_enc IS
--   'Robot/explorer: enc:v1 sealed DeviceTrustRecord (the public key the parent''s app verified and the family''s proof key). Server cannot open it.';
-- COMMENT ON TABLE public.authorized_client_kids IS
--   'The kids a paired device (robot, explorer) may reach. is_default = the one it was set up for.';
