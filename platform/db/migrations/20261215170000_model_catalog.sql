-- Server-sent model catalog: platform_config `model_catalog`, served publicly
-- by GET /api/public/model-catalog and merged by every client over its
-- built-in model registry (@dodi/ai model-catalog.ts), so models can be
-- added, hidden or made the seed for a fresh pick without an app release.
--
-- Seeded empty: clients keep their built-in lists until this row is edited.
-- Shape (version 1; a client ignores any other version):
--   {
--     "version": 1,
--     "providers": {
--       "<provider id>": {
--         "models": [ { "id", "name", "capabilities": [...], "maxOutputTokens"?,
--                       "imageSizing"?: "aspect_ratio" | "dimensions",
--                       "aspectRatios"?: ["4:5", ...], "requires"?: ["<feature>"] } ],
--         "hidden": ["<built-in model id>"],
--         "defaultModels": { "voice" | "thinking" | "agentic" | "image": "<model id>" },
--         "voices": [ { "id", "name" } ]
--       }
--     }
--   }
-- Catalog models are listed first (a built-in id is replaced), then the
-- remaining built-in ones minus `hidden`. Only providers a client already has
-- adapters for are patched; a model whose `requires` names a feature the
-- client lacks is skipped by that client.

INSERT INTO public.platform_config (key, value)
VALUES ('model_catalog', '{"version": 1, "providers": {}}'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- reverse:
-- DELETE FROM public.platform_config WHERE key = 'model_catalog';
