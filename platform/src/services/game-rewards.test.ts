import { readFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createTestDb, type TestDatabase } from "../test-support/pglite-db";

import {
  addSharedAsset,
  approveAssetPublication,
  listPendingAssetPublications,
  listPublishedAssets,
  submitAssetPublication,
} from "./character-asset-publications";
import { getPublishedGame, getPublishedGameDetail } from "./discover";
import { submitPublication } from "./game-publications";
import { earliestStartedDate, listGameRewards } from "./game-rewards";
import { buildReviewPrompt } from "./publication-review";

vi.mock("@/lib/landing-rebuild", () => ({ triggerLandingRebuild: vi.fn(async () => {}) }));

/**
 * Game rewards end to end on the platform: a publisher publishes reward
 * accessories (hidden from Discover, not addable), submits a game whose
 * milestones name them (ownership checked), and other families get each
 * reward only through the rewards listing, once its date has started
 * somewhere on Earth and the accessory is live.
 */

const HAT = readFileSync(
  path.resolve(__dirname, "../../../characters/accessories/party_hat/party_hat.glb"),
).toString("base64");

const BUNDLE =
  '<html><head><script type="application/dodi-translations">' +
  '{"sourceLocale":"en","locales":{"en":{"go":"Go!"},"de":{"go":"Los!"}}}' +
  "</script></head><body>milestone_reached set_milestone_result</body></html>";

const CONTENT = {
  title: "Advent",
  description: "24 doors",
  codeBundle: BUNDLE,
  markdown: "# Advent",
  learningGoal: "",
  successDefinition: "",
  successCriteria: {},
  previewImage: null,
  translations: {
    en: { title: "Advent", description: "24 doors" },
    de: { title: "Advent", description: "24 Türchen" },
  },
};

describe("game rewards", () => {
  let t: TestDatabase;
  let publisher: string;
  let stranger: string;
  let sourceGameId: string;
  let ownAssetId: string;
  let strangerAssetId: string;

  async function insertAsset(accountId: string): Promise<string> {
    const row = await t.serviceDb
      .insertInto("character_assets")
      .values({
        account_id: accountId,
        kind: "accessory",
        name_enc: "enc:v1:name",
        glb_enc: "enc:v1:glb",
        byte_size: 1000,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return row.id;
  }

  const publishAsset = (accountId: string, sourceAssetId: string, isReward: boolean, name = "Santa hat") =>
    submitAssetPublication(t.serviceDb, {
      accountId,
      sourceAssetId,
      name,
      description: "",
      glbBase64: HAT,
      previewImage: null,
      isReward,
      nameTranslations: { de: "Nikolausmütze" },
    });

  beforeAll(async () => {
    t = await createTestDb();
    publisher = await t.createAccount("publisher@example.com");
    stranger = await t.createAccount("stranger@example.com");
    await t.serviceDb
      .updateTable("accounts")
      .set({ publication_handle: "dodi_team", monthly_game_publication_limit: 100 })
      .where("id", "=", publisher)
      .execute();
    await t.serviceDb
      .updateTable("accounts")
      .set({ publication_handle: "stranger" })
      .where("id", "=", stranger)
      .execute();
    const kid = await t.serviceDb
      .insertInto("kids")
      .values({ account_id: publisher, display_name: "enc:kid", social_id: "sid-rewards" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const game = await t.serviceDb
      .insertInto("games")
      .values({
        account_id: publisher,
        kid_id: kid.id,
        title: "enc:v1:title",
        code_bundle: "enc:v1:bundle",
        milestones: JSON.stringify("enc:v1:milestones"),
        created_by: "parent",
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    sourceGameId = game.id;
    ownAssetId = await insertAsset(publisher);
    strangerAssetId = await insertAsset(stranger);
  }, 60_000);

  afterAll(async () => {
    await t?.close();
  });

  describe("reward accessories on Discover", () => {
    it("are only accessories, queue with is_reward, stay off the list and cannot be added", async () => {
      const status = await publishAsset(publisher, ownAssetId, true);
      expect(status.is_reward).toBe(true);
      const pending = await listPendingAssetPublications(t.serviceDb);
      expect(pending.find((p) => p.id === status.id)?.is_reward).toBe(true);
      expect(await approveAssetPublication(t.serviceDb, status.id)).toBe("ok");

      expect((await listPublishedAssets(t.serviceDb, stranger)).map((a) => a.id)).not.toContain(status.id);
      await expect(addSharedAsset(t.serviceDb, t.serviceDb, stranger, status.id)).rejects.toMatchObject({
        code: "not_found",
      });
      const row = await t.serviceDb
        .selectFrom("published_character_assets")
        .select(["name_translations"])
        .where("id", "=", status.id)
        .executeTakeFirstOrThrow();
      expect(row.name_translations).toEqual({ de: "Nikolausmütze" });
    });

    it("use their own rate limit bucket", async () => {
      const buckets = await t.serviceDb
        .selectFrom("account_rate_limit_windows")
        .select("bucket")
        .where("account_id", "=", publisher)
        .execute();
      expect(buckets.map((b) => b.bucket)).toContain("asset_reward_publication");
      expect(buckets.map((b) => b.bucket)).not.toContain("asset_publication");
    });
  });

  describe("submitting a game with milestones", () => {
    let ownRewardId: string;
    let strangerRewardId: string;
    let plainAssetId: string;

    beforeAll(async () => {
      ownRewardId = (await publishAsset(publisher, ownAssetId, true)).id;
      await approveAssetPublication(t.serviceDb, ownRewardId);
      strangerRewardId = (await publishAsset(stranger, strangerAssetId, true)).id;
      const plainSource = await insertAsset(publisher);
      plainAssetId = (await publishAsset(publisher, plainSource, false, "Scarf")).id;
    });

    const submit = (milestones: unknown) =>
      submitPublication(t.serviceDb, {
        sourceGameId,
        accountId: publisher,
        content: { ...CONTENT, milestones: milestones as never },
      });

    it("refuses another publisher's reward and a non-reward accessory", async () => {
      await expect(
        submit({ v: 1, items: [{ key: "door-01", reward: strangerRewardId }] }),
      ).rejects.toMatchObject({ message: "publication_rewards_invalid" });
      await expect(
        submit({ v: 1, items: [{ key: "door-01", reward: plainAssetId }] }),
      ).rejects.toMatchObject({ message: "publication_rewards_invalid" });
      await expect(submit({ v: 1, items: [{ key: "door-01", reward: "not-a-uuid" }] })).rejects.toMatchObject({
        message: "publication_rewards_invalid",
      });
    });

    it("refuses a malformed declaration", async () => {
      await expect(submit({ v: 1, items: [{ key: "a" }, { key: "a" }] })).rejects.toMatchObject({
        message: "publication_milestones_invalid",
      });
    });

    it("stores the milestones on the copy, and projections never carry reward ids", async () => {
      const declared = {
        v: 1,
        items: [
          { key: "door-01", label: "Door 1", availableOn: "2026-12-01", reward: ownRewardId },
          { key: "door-24", label: "Door 24", availableOn: "2026-12-24", reward: ownRewardId },
          { key: "bonus" },
        ],
      };
      const copy = await submit(declared);
      expect(copy.milestones).toEqual(declared);

      const prompt = buildReviewPrompt(copy, [], { [ownRewardId]: "Santa hat" });
      expect(prompt.user).toContain("door-01");
      expect(prompt.user).toContain("reward: Santa hat");

      await t.serviceDb
        .updateTable("games")
        .set({ published_at: new Date().toISOString(), approved_by: "system" })
        .where("id", "=", copy.id)
        .execute();
      const detail = await getPublishedGameDetail(t.serviceDb, copy.id);
      const playable = await getPublishedGame(t.serviceDb, copy.id);
      for (const projected of [detail?.milestones, playable?.milestones]) {
        expect(JSON.stringify(projected)).not.toContain(ownRewardId);
        expect(projected).toEqual({
          v: 1,
          items: [
            { key: "door-01", label: "Door 1", availableOn: "2026-12-01" },
            { key: "door-24", label: "Door 24", availableOn: "2026-12-24" },
            { key: "bonus" },
          ],
        });
      }
    });

    it("releases a reward once its date started somewhere, and only while the accessory is live", async () => {
      const copy = await t.serviceDb
        .selectFrom("games")
        .select("id")
        .where("source_game_id", "=", sourceGameId)
        .executeTakeFirstOrThrow();

      // 2026-11-30 09:59 UTC: in UTC+14 it is still Nov 30, 23:59.
      const before = await listGameRewards(t.serviceDb, copy.id, new Date("2026-11-30T09:59:00Z"));
      expect(before?.find((m) => m.key === "door-01")).toMatchObject({ is_released: false, reward: null });
      expect(before?.find((m) => m.key === "bonus")).toMatchObject({ is_released: true, reward: null });

      // 10:00 UTC: Dec 1 has begun in Kiribati.
      const after = await listGameRewards(t.serviceDb, copy.id, new Date("2026-11-30T10:00:00Z"));
      const door1 = after?.find((m) => m.key === "door-01");
      expect(door1).toMatchObject({
        is_released: true,
        available_on: "2026-12-01",
        reward: {
          id: ownRewardId,
          kind: "accessory",
          name: "Santa hat",
          name_translations: { de: "Nikolausmütze" },
          fits_character: "dodi",
        },
      });
      expect(after?.find((m) => m.key === "door-24")).toMatchObject({ is_released: false, reward: null });

      // A resubmitted (unapproved) accessory is withheld again.
      await publishAsset(publisher, ownAssetId, true);
      const withheld = await listGameRewards(t.serviceDb, copy.id, new Date("2026-12-02T00:00:00Z"));
      expect(withheld?.find((m) => m.key === "door-01")).toMatchObject({ is_released: false, reward: null });
    });

    it("replaces a reward's file in place: same published id, back to review, then released again", async () => {
      const copy = await t.serviceDb
        .selectFrom("games")
        .select("id")
        .where("source_game_id", "=", sourceGameId)
        .executeTakeFirstOrThrow();
      const resubmitted = await publishAsset(publisher, ownAssetId, true);
      expect(resubmitted.id).toBe(ownRewardId);
      expect(resubmitted).toMatchObject({ state: "in_review", is_reward: true });
      const during = await listGameRewards(t.serviceDb, copy.id, new Date("2026-12-02T00:00:00Z"));
      expect(during?.find((m) => m.key === "door-01")).toMatchObject({ is_released: false, reward: null });

      expect(await approveAssetPublication(t.serviceDb, ownRewardId)).toBe("ok");
      const after = await listGameRewards(t.serviceDb, copy.id, new Date("2026-12-02T00:00:00Z"));
      expect(after?.find((m) => m.key === "door-01")).toMatchObject({ is_released: true, reward: { id: ownRewardId } });
      // The game itself was never resubmitted.
      const game = await t.serviceDb
        .selectFrom("games")
        .select(["published_at"])
        .where("id", "=", copy.id)
        .executeTakeFirstOrThrow();
      expect(game.published_at).not.toBeNull();
    });

    it("answers null for a game that is not live", async () => {
      expect(await listGameRewards(t.serviceDb, sourceGameId)).toBeNull();
    });
  });

  it("computes the earliest started date", () => {
    expect(earliestStartedDate(new Date("2026-11-30T09:59:59Z"))).toBe("2026-11-30");
    expect(earliestStartedDate(new Date("2026-11-30T10:00:00Z"))).toBe("2026-12-01");
  });
});
