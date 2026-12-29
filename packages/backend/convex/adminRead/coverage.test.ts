import { describe, expect, test } from "vitest";

import type { Id } from "../_generated/dataModel";
import { adminReadMayCover } from "./coverage";

const acme = "acme" as Id<"workspaces">;
const beta = "beta" as Id<"workspaces">;
const announcement = { workspaceId: acme, announcedAt: 1_000 };
const chat = { workspaceId: acme, createdAt: 2_000 };

describe("what admin read may cover", () => {
  test("a company's chat made after its announcement, words and all", () => {
    expect(adminReadMayCover(chat, 2_000, announcement)).toBe(true);
    expect(adminReadMayCover(chat, null, announcement)).toBe(true);
  });

  test("nothing until that company has been told", () => {
    expect(adminReadMayCover(chat, 2_000, null)).toBe(false);
    expect(adminReadMayCover(chat, 2_000, { workspaceId: beta, announcedAt: 1 })).toBe(false);
  });

  test("nothing from before the announcement, or on its very moment", () => {
    for (const createdAt of [500, 1_000]) {
      expect(adminReadMayCover({ ...chat, createdAt }, createdAt, announcement)).toBe(false);
    }
  });

  test("a later branch or copy that holds earlier words stays out", () => {
    expect(adminReadMayCover(chat, 500, announcement)).toBe(false);
    expect(adminReadMayCover(chat, 1_000, announcement)).toBe(false);
  });

  test("never a personal, other company's, locked, incognito or deleted chat", () => {
    const refused = [
      { workspaceId: undefined },
      { workspaceId: beta },
      { lock: { v: 1 } as never },
      { incognito: true },
      { deletedAt: 3_000 },
    ];
    for (const change of refused) {
      expect(adminReadMayCover({ ...chat, ...change }, 2_000, announcement)).toBe(false);
    }
    const personal = { createdAt: 2_000 };
    expect(adminReadMayCover(personal, 2_000, announcement)).toBe(false);
  });
});
