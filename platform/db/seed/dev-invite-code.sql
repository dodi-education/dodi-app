-- Development seed: an active invite code for local registration in invite mode.
INSERT INTO public.invite_codes (id, code, is_active, max_uses, note, created_at, updated_at) VALUES ('c9ddf365-c462-49a3-841a-8ed43e958f73', 'DODI-BETA', true, NULL, 'Seeded dev invite code', '2026-09-08 14:21:21.866913+00', '2026-09-08 14:21:21.866913+00') ON CONFLICT DO NOTHING;
-- Development seed: an invite code that grants €5 of dodi AI credit (open the
-- web app at /register?invite=DODI-CREDITS).
INSERT INTO public.invite_codes (id, code, is_active, max_uses, note, dodi_ai_credit_cents, created_at, updated_at) VALUES ('5c3f0a2e-7b1d-4c6e-9a8f-2d4e6b8c0a12', 'DODI-CREDITS', true, NULL, 'Seeded dev invite code with dodi AI credit', 500, '2026-12-15 12:00:00+00', '2026-12-15 12:00:00+00') ON CONFLICT DO NOTHING;
