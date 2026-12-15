import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ serviceDb: {} }));
vi.mock("@/services/model-catalog", () => ({ getModelCatalog: vi.fn() }));

import { getModelCatalog } from "@/services/model-catalog";

import { GET } from "./route";

beforeEach(() => {
  vi.mocked(getModelCatalog).mockReset();
});

describe("GET /api/public/model-catalog", () => {
  it("serves the catalog without auth, publicly cacheable", async () => {
    const catalog = { version: 1, providers: { venice: { defaultModels: { image: "nano-banana-3" } } } };
    vi.mocked(getModelCatalog).mockResolvedValue(catalog);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("public");
    await expect(res.json()).resolves.toEqual(catalog);
  });

  it("serves null when no catalog is configured", async () => {
    vi.mocked(getModelCatalog).mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toBeNull();
  });

  it("answers 500 without details when the read fails", async () => {
    vi.mocked(getModelCatalog).mockRejectedValue(new Error("db down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await GET();
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("db down");
  });
});
