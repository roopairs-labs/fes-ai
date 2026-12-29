import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/* A new ordinary chat records its company with newChatCompany
   (convex/sharing/chatCompany.ts). This lists every place that makes a chat,
   so a new one can't skip the question. */

const KNOWN: Readonly<Record<string, { chats: number; withCompany: number }>> = {
  "appRecords.ts": { chats: 1, withCompany: 1 },
  // sendUserMessage: an ordinary chat, and an incognito one that has no company.
  "messages.ts": { chats: 2, withCompany: 1 },
  // forkSharedThread and branchThread.
  "threads.ts": { chats: 2, withCompany: 2 },
  // createLockedThread: a locked chat has no company.
  "lockedThreads.ts": { chats: 1, withCompany: 0 },
};

const CONVEX = join(import.meta.dir, "..", "convex");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === "_generated" || name === "node_modules") return [];
    if (statSync(path).isDirectory()) return files(path);
    return name.endsWith(".ts") && !/\.(test|fixtures)\.ts$/.test(name) ? [path] : [];
  });
}

test("every place that makes a chat is listed, with whether it records the company", () => {
  const found: Record<string, { chats: number; withCompany: number }> = {};
  for (const path of files(CONVEX)) {
    const source = readFileSync(path, "utf8");
    const chats = source.match(/\binsert\(\s*["'`]threads["'`]/g)?.length ?? 0;
    if (chats === 0) continue;
    const withCompany = source.match(/\.\.\.\(await newChatCompany\(/g)?.length ?? 0;
    found[relative(CONVEX, path).replace(/\\/g, "/")] = { chats, withCompany };
  }
  expect(found).toEqual({ ...KNOWN });
});
