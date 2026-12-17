-- Pairing dodi devices from the parent's app, and what a device may reach.
--
-- The app creates a code (device_setups), the device redeems it with its
-- public keys, the app checks the device's proof and hands it a key: the
-- screen-free explorer gets one kid's key, dodi-bot (kind robot) the family's.
-- The secret inside the code never reaches this database, so neither it nor
-- anyone reading it can pass off another device or another key
-- (@dodi/protocol/device-pairing). The Wi-Fi details in an explorer's code
-- never reach it either.
--
-- authorized_client_kids lists the kids a device may reach: exactly the paired
-- one for an explorer, the ones the parent allows for a robot. The platform
-- refuses everything else, on every request.
--
--   kid_key_wrap  explorer: the kid's data key, wrapped to the device
--                 (JSON { key_id, wrap, proof }). A robot's wrap of the family
--                 key stays in accounts.vault_keys.
--   trust_enc     which public key the parent's app verified, and the key the
--                 family proves later keys with, sealed under the family key
--
-- Robots no longer show a code of their own; pairing_code is for agents.

ALTER TABLE public.authorized_clients
  DROP CONSTRAINT authorized_clients_kind_check,
  DROP CONSTRAINT authorized_clients_paired_sign_key_check,
  DROP CONSTRAINT authorized_clients_provider_keys_agent_check,
  ADD COLUMN kid_key_wrap text,
  ADD COLUMN trust_enc text;

ALTER TABLE public.authorized_clients
  ADD CONSTRAINT authorized_clients_kind_check CHECK (kind IN ('browser', 'app', 'robot', 'explorer', 'agent')),
  ADD CONSTRAINT authorized_clients_paired_sign_key_check CHECK (
    kind NOT IN ('robot', 'explorer', 'agent') OR sign_public_key IS NOT NULL
  ),
  ADD CONSTRAINT authorized_clients_provider_keys_check CHECK (
    provider_keys_sealed IS NULL OR (kind IN ('agent', 'robot') AND char_length(provider_keys_sealed) <= 20000)
  ),
  ADD CONSTRAINT authorized_clients_kid_key_wrap_check CHECK (
    kid_key_wrap IS NULL OR (kind = 'explorer' AND char_length(kid_key_wrap) <= 8000)
  ),
  ADD CONSTRAINT authorized_clients_trust_enc_check CHECK (
    trust_enc IS NULL OR (starts_with(trust_enc, 'enc:v1:k1:') AND char_length(trust_enc) <= 8000)
  ),
  ADD CONSTRAINT authorized_clients_id_account_id_key UNIQUE (id, account_id);

COMMENT ON COLUMN public.authorized_clients.kind IS
  'browser | app (signed in, registered when adding its own wrap) | robot (dodi-bot) | explorer (screen-free dodi; both paired via device_setups) | agent (paired via enroll/claim/activate; scoped).';
COMMENT ON COLUMN public.authorized_clients.kid_key_wrap IS
  'Explorer only: JSON { key_id, wrap, proof }, its kid''s data key wrapped to its KEM key. Server cannot open it.';
COMMENT ON COLUMN public.authorized_clients.trust_enc IS
  'Robot/explorer: enc:v1 sealed DeviceTrustRecord (the public key the parent''s app verified and the family''s proof key). Server cannot open it.';

CREATE TABLE public.authorized_client_kids (
  client_id uuid NOT NULL,
  kid_id uuid NOT NULL,
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  is_default boolean DEFAULT false NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  PRIMARY KEY (client_id, kid_id),
  CONSTRAINT authorized_client_kids_client_fkey FOREIGN KEY (client_id, account_id)
    REFERENCES public.authorized_clients(id, account_id) ON DELETE CASCADE,
  CONSTRAINT authorized_client_kids_kid_fkey FOREIGN KEY (kid_id, account_id)
    REFERENCES public.kids(id, account_id) ON DELETE CASCADE
);
CREATE INDEX authorized_client_kids_kid_id_idx ON public.authorized_client_kids (kid_id);
CREATE UNIQUE INDEX authorized_client_kids_default_key ON public.authorized_client_kids (client_id) WHERE is_default;

ALTER TABLE public.authorized_client_kids ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can view own device kids" ON public.authorized_client_kids
  FOR SELECT USING (app.current_account_id() = account_id);
CREATE POLICY "Users can create device kids for own account" ON public.authorized_client_kids
  FOR INSERT WITH CHECK (app.current_account_id() = account_id);
CREATE POLICY "Users can delete own device kids" ON public.authorized_client_kids
  FOR DELETE USING (app.current_account_id() = account_id);

COMMENT ON TABLE public.authorized_client_kids IS
  'The kids a paired device (robot, explorer) may reach. is_default = the one it was set up for.';

CREATE TABLE public.device_setups (
  id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  kid_id uuid NOT NULL,
  kind text NOT NULL,
  lookup_id text NOT NULL,
  status text DEFAULT 'open' NOT NULL,
  expires_at timestamp with time zone NOT NULL,
  device_name text,
  device_id text,
  kem_public_key text,
  sign_public_key text,
  kem_key_signature text,
  device_proof text,
  key_delivery text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT device_setups_kind_check CHECK (kind IN ('robot', 'explorer')),
  CONSTRAINT device_setups_status_check CHECK (status IN ('open', 'redeemed', 'completed', 'cancelled')),
  CONSTRAINT device_setups_redeemed_check CHECK (
    status IN ('open', 'cancelled')
    OR (device_id IS NOT NULL AND kem_public_key IS NOT NULL AND sign_public_key IS NOT NULL
        AND kem_key_signature IS NOT NULL AND device_proof IS NOT NULL)
  ),
  CONSTRAINT device_setups_completed_check CHECK ((status = 'completed') = (key_delivery IS NOT NULL)),
  CONSTRAINT device_setups_kid_fkey FOREIGN KEY (kid_id, account_id)
    REFERENCES public.kids(id, account_id) ON DELETE CASCADE
);
CREATE INDEX device_setups_account_id_idx ON public.device_setups (account_id);
-- A robot's lookup id is only four characters, so it is unique among live setups, not for ever.
CREATE UNIQUE INDEX device_setups_live_lookup_key ON public.device_setups (lookup_id)
  WHERE status IN ('open', 'redeemed');

ALTER TABLE public.device_setups ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can view own device setups" ON public.device_setups
  FOR SELECT USING (app.current_account_id() = account_id);

COMMENT ON TABLE public.device_setups IS
  'A pairing code a parent created, for ten minutes and one device. Written by the service role only.';
COMMENT ON COLUMN public.device_setups.lookup_id IS
  'Names the setup. The secret in the same code never gets here.';
COMMENT ON COLUMN public.device_setups.key_delivery IS
  'JSON { key_id, wrap, proof } for the device to pick up: the key wrapped to its KEM key and the family''s proof.';

-- Which devices parents can add. Empty until a device exists that understands the code.
INSERT INTO public.platform_config (key, value) VALUES ('device_pairing', '{"kinds": []}')
ON CONFLICT (key) DO NOTHING;

-- Robots of the old flow have no kid and no trust record: they pair again.
UPDATE public.authorized_clients SET status = 'revoked' WHERE kind = 'robot';

-- reverse:
-- DELETE FROM public.platform_config WHERE key = 'device_pairing';
-- DROP TABLE public.device_setups;
-- DROP TABLE public.authorized_client_kids;
-- DELETE FROM public.authorized_clients WHERE kind = 'explorer';
-- UPDATE public.authorized_clients SET provider_keys_sealed = NULL WHERE kind = 'robot';
-- ALTER TABLE public.authorized_clients
--   DROP CONSTRAINT authorized_clients_id_account_id_key,
--   DROP CONSTRAINT authorized_clients_trust_enc_check,
--   DROP CONSTRAINT authorized_clients_kid_key_wrap_check,
--   DROP CONSTRAINT authorized_clients_provider_keys_check,
--   DROP CONSTRAINT authorized_clients_paired_sign_key_check,
--   DROP CONSTRAINT authorized_clients_kind_check,
--   DROP COLUMN trust_enc,
--   DROP COLUMN kid_key_wrap;
-- ALTER TABLE public.authorized_clients
--   ADD CONSTRAINT authorized_clients_kind_check CHECK (kind IN ('browser', 'app', 'robot', 'agent')),
--   ADD CONSTRAINT authorized_clients_paired_sign_key_check CHECK (
--     kind NOT IN ('robot', 'agent') OR sign_public_key IS NOT NULL
--   ),
--   ADD CONSTRAINT authorized_clients_provider_keys_agent_check CHECK (
--     provider_keys_sealed IS NULL OR (kind = 'agent' AND char_length(provider_keys_sealed) <= 20000)
--   );
