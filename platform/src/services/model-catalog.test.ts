import { describe, expect, it } from "vitest";

import { createTestDb } from "@/test-support/pglite-db";

import { getModelCatalog } from "./model-catalog";

describe("getModelCatalog", () => {
  it("serves the seeded (empty) catalog after migrations", async () => {
    const { serviceDb } = await createTestDb();
    await expect(getModelCatalog(serviceDb)).resolves.toEqual({ version: 1, providers: {} });
  });

  it("passes the stored document through verbatim, entries for newer clients included", async () => {
    const { serviceDb } = await createTestDb();
    const document = {
      version: 1,
      providers: {
        gemini: {
          models: [{ id: "future", name: "Future", capabilities: ["image"], requires: ["not-built-yet"] }],
        },
        "provider-from-the-future": { models: [] },
      },
    };
    await serviceDb
      .updateTable("platform_config")
      .set({ value: JSON.stringify(document) })
      .where("key", "=", "model_catalog")
      .execute();
    await expect(getModelCatalog(serviceDb)).resolves.toEqual(document);
  });

  it("withholds a row that is not a catalog, and is null without a row", async () => {
    const { serviceDb } = await createTestDb();
    await serviceDb
      .updateTable("platform_config")
      .set({ value: JSON.stringify(["not", "a", "catalog"]) })
      .where("key", "=", "model_catalog")
      .execute();
    await expect(getModelCatalog(serviceDb)).resolves.toBeNull();

    await serviceDb.deleteFrom("platform_config").where("key", "=", "model_catalog").execute();
    await expect(getModelCatalog(serviceDb)).resolves.toBeNull();
  });
});
