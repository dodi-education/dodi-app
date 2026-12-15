-- dodi AI image default: Grok Imagine → Nano Banana 3, still on Venice.
--
-- Server-only switch: clients resolve the "default" model sentinel against
-- this row at call time, so every release picks it up without an update.
-- Only the image model changes; the other categories and the provider stay.
-- SYNC TOUCHPOINT: dodi-com ops_config.service_models must name the same
-- model (dodi-com/db/migrations/20261215160000_image_nano_banana_3.sql), or
-- image usage is billed at the fallback margin instead of the published price.

UPDATE public.platform_config
SET value = jsonb_set(value, '{image,model}', '"nano-banana-3"'),
    updated_at = now()
WHERE key = 'dodi_ai_defaults'
  AND value #>> '{image,provider}' = 'venice';

-- reverse:
-- UPDATE public.platform_config
-- SET value = jsonb_set(value, '{image,model}', '"grok-imagine-image"'),
--     updated_at = now()
-- WHERE key = 'dodi_ai_defaults'
--   AND value #>> '{image,provider}' = 'venice';
