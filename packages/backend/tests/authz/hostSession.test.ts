import { describe, expect, test } from "bun:test";

import { GATED_IN_IMPLEMENTATION, PUBLIC_ALLOWLIST } from "../../convex/membership/publicAllowlist";
import { PEOPLE, useAuthzEnv, type Backend } from "./lib/backend";
import { Stage, summarize } from "./lib/probe";
import { publicFunctions } from "./lib/surface";

/* A member whose seat and Clerk session are both good, and whose session still
   doesn't count because of a host app. Every public function is called, so a
   new one is covered the day it lands. */

const HOUR = 60 * 60 * 1000;

const SESSIONS: Readonly<Record<string, (t: Backend) => Promise<void>>> = {
  "has ended, because AI was turned off there": async (t) => {
    await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("hostSessions", {
        issuer: "https://acme-jobs.example",
        company: "42",
        hostUserId: "acme-7",
        userId: PEOPLE.member.subject,
        ticketAt: now - HOUR,
        passMadeAt: now - HOUR,
        until: now + HOUR,
        sessionId: PEOPLE.member.sid,
        endedAt: now,
        endedWhy: "AI turned off",
      });
    });
  },
  "could be from a ticket, and nobody has said so yet": async (t) => {
    await t.run(async (ctx) => {
      await ctx.db.insert("hostPeople", { userId: PEOPLE.member.subject, ownSessions: ["sess_another"] });
    });
  },
};

const isOpen = (key: string) => key in PUBLIC_ALLOWLIST || key in GATED_IN_IMPLEMENTATION;

const CASES = (["invite_only", "public"] as const).flatMap((mode) =>
  Object.entries(SESSIONS).map(([what, prepare]) => ({ mode, what, prepare })),
);

for (const { mode, what, prepare } of CASES) {
  describe(`a member whose session ${what} (${mode})`, () => {
    useAuthzEnv(mode);

    test("is refused by every function off the public allowlist", async () => {
      const gated = (await publicFunctions()).filter(({ key }) => !isOpen(key));
      expect(gated.length).toBeGreaterThan(200);
      const stage = await Stage.open({ prepare });
      const wrong: string[] = [];
      for (const entry of gated) {
        const line = summarize(await stage.probe(entry, "member"));
        if (line !== "denied NOT_SIGNED_IN") wrong.push(`${entry.key}: ${line}`);
      }
      expect(wrong).toEqual([]);
    }, 60_000);

    test("gets from the public allowlist what a signed-out caller gets", async () => {
      const stage = await Stage.open({ prepare });
      const different: string[] = [];
      for (const entry of await publicFunctions()) {
        if (!isOpen(entry.key)) continue;
        const theirs = summarize(await stage.probe(entry, "member"));
        if (theirs !== summarize(await stage.probe(entry, "visitor"))) different.push(`${entry.key}: ${theirs}`);
      }
      /* It answers "refused": the sweep's sign-in is another member's. */
      expect(different).toEqual(["hostApps/sessions:begin: ok (data)"]);
    }, 60_000);

    test("gets no locked reply", async () => {
      const stage = await Stage.open({ prepare });
      const locked = await stage.request("member", ({ rows }) => ({
        path: "/locked-stream",
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          threadId: rows.threads,
          assistantId: rows.messages,
          messages: [{ role: "user", content: "Hello" }],
        }),
      }));
      expect(locked).toMatchObject({ status: 401, changed: [], egress: [], markers: [] });
    });
  });

  describe(`the same, ${what}, with chat audiences on (${mode})`, () => {
    useAuthzEnv(mode, { FES_THREAD_AUDIENCES: "on" });

    test("gets no attachment", async () => {
      const stage = await Stage.open({ prepare });
      const file = await stage.request("member", ({ rows }) => ({
        path: `/sharing/attachment?messageId=${rows.messages}&attachmentId=file-1`,
      }));
      expect(file).toMatchObject({ status: 401, changed: [], markers: [] });
    });
  });
}
