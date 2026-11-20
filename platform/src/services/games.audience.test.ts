import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createTestDb, type TestDatabase } from "../test-support/pglite-db";

import { isGameVisibleToKid, listGames, replaceGameSharings } from "./games";
import { deleteKid } from "./kids";

/**
 * "Who can play" against the database. A game belongs to the family, never to
 * a kid: its sharing rows are the whole audience, and deleting a kid's
 * profile takes that kid's sharing rows with it but never a game.
 */

let t: TestDatabase;
let ACCOUNT: string;
let ADA: string;
let LUDWIG: string;
let GAME: string;

async function createKid(accountId: string, socialId: string): Promise<string> {
  const { id } = await t.serviceDb
    .insertInto("kids")
    .values({ account_id: accountId, display_name: "enc:v1:kid", social_id: socialId })
    .returning("id")
    .executeTakeFirstOrThrow();
  return id;
}

async function gameRow() {
  return t.serviceDb.selectFrom("games").selectAll().where("id", "=", GAME).executeTakeFirst();
}

async function libraryOf(kidId: string): Promise<string[]> {
  const games = await listGames(t.scopedDb(ACCOUNT), { kidId, includeSystem: false, accountId: ACCOUNT });
  return games.map((game) => game.id);
}

async function share(kidIds: string[], family = false): Promise<void> {
  await replaceGameSharings(t.scopedDb(ACCOUNT), GAME, ACCOUNT, { family, kidIds });
}

beforeAll(async () => {
  t = await createTestDb();
  ACCOUNT = await t.createAccount("family@example.com");
  ADA = await createKid(ACCOUNT, "kid-a");
  LUDWIG = await createKid(ACCOUNT, "kid-l");
  const { id } = await t.serviceDb
    .insertInto("games")
    .values({
      account_id: ACCOUNT,
      title: "enc:v1:k1:title",
      code_bundle: "enc:v1:k1:code",
      created_by: "parent",
      progress_kind: "open",
      is_active: true,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  GAME = id;
});

afterAll(async () => {
  await t.close();
});

beforeEach(async () => {
  await t.serviceDb.deleteFrom("game_sharings").execute();
});

describe("who can play", () => {
  it("a game shared with one kid is in that kid's library only", async () => {
    await share([LUDWIG]);
    expect(await libraryOf(LUDWIG)).toEqual([GAME]);
    expect(await libraryOf(ADA)).toEqual([]);
  });

  it("opens for the picked kid only (deep link, plays, rewards)", async () => {
    await share([LUDWIG]);
    const game = (await gameRow())!;
    expect(await isGameVisibleToKid(t.scopedDb(ACCOUNT), game, LUDWIG, ACCOUNT)).toBe(true);
    expect(await isGameVisibleToKid(t.scopedDb(ACCOUNT), game, ADA, ACCOUNT)).toBe(false);
  });

  it("a family game is in every kid's library", async () => {
    await share([], true);
    expect(await libraryOf(LUDWIG)).toEqual([GAME]);
    expect(await libraryOf(ADA)).toEqual([GAME]);
  });

  it("a game shared with nobody is in no kid's library", async () => {
    const game = (await gameRow())!;
    expect(await libraryOf(LUDWIG)).toEqual([]);
    expect(await libraryOf(ADA)).toEqual([]);
    expect(await isGameVisibleToKid(t.scopedDb(ACCOUNT), game, ADA, ACCOUNT)).toBe(false);
  });
});

describe("deleting a kid's profile", () => {
  it("keeps the family's games and drops only that kid's sharing", async () => {
    const leaving = await createKid(ACCOUNT, "kid-x");
    await share([leaving, LUDWIG]);
    await deleteKid(t.scopedDb(ACCOUNT), leaving);
    expect(await gameRow()).toBeDefined();
    expect(await libraryOf(LUDWIG)).toEqual([GAME]);
    const rows = await t.serviceDb.selectFrom("game_sharings").select("kid_id").where("game_id", "=", GAME).execute();
    expect(rows).toEqual([{ kid_id: LUDWIG }]);
  });
});
