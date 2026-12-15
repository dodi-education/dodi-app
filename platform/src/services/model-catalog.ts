import type { Db } from "@/lib/db";

/**
 * Read the server-sent model catalog from platform_config (row key
 * `model_catalog`, seeded by migration). platform_config is default-deny, so
 * callers pass `serviceDb`; the value holds no secrets and is served to every
 * client verbatim via GET /api/public/model-catalog.
 *
 * Verbatim on purpose: each client parses the document leniently against what
 * its own build supports (`parseModelCatalog` in @dodi/ai), so entries meant
 * for newer clients must pass through this server untouched. Only a document
 * that is not a catalog at all (no object, no numeric `version`) is withheld.
 *
 * Null ⇒ no catalog: clients use their built-in model registry.
 */
export async function getModelCatalog(db: Db): Promise<Record<string, unknown> | null> {
  const row = await db
    .selectFrom("platform_config")
    .select("value")
    .where("key", "=", "model_catalog")
    .executeTakeFirst();

  const value: unknown = row?.value ?? null;
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    typeof (value as Record<string, unknown>).version !== "number"
  ) {
    return null;
  }
  return value as Record<string, unknown>;
}
