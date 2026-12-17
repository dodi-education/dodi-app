import { expect, it } from "vitest";

import { createIpRateLimit } from "./ip-rate-limit";

const from = (ip: string) => new Request("https://x.test", { headers: { "x-forwarded-for": ip } });

it("counts per address and starts over after the window", () => {
  const isAllowed = createIpRateLimit({ limit: 2, windowMs: 1000 });
  expect([0, 1, 2].map((t) => isAllowed(from("1.1.1.1"), t))).toEqual([true, true, false]);
  expect(isAllowed(from("2.2.2.2"), 3)).toBe(true);
  expect(isAllowed(from("1.1.1.1"), 1001)).toBe(true);
});
