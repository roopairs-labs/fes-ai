import { describe, expect, test } from "bun:test";

import { GATED_IN_IMPLEMENTATION, PUBLIC_ALLOWLIST } from "../../convex/membership/publicAllowlist";
import { PEOPLE, useAuthzEnv, type Backend } from "./lib/backend";
import { Stage, summarize } from "./lib/probe";
import { publicFunctions } from "./lib/surface";

/* A member whose session came from a host app and has ended, because AI was
   turned off there. Their seat and Clerk's session are both still good. Every
   public function is called, so a new one is covered the day it lands. */

const HOUR = 60 * 60 * 1000;

async function endedSession(t: Backend) {
  await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("hostSessions", {
      issuer: "https://acme-jobs.example",
      company: "42",
      hostUserId: "acme-7",
      userId: PEOPLE.member.subject,
      openedAt: now - HOUR,
      passMadeAt: now - HOUR,
      until: now + HOUR,
      sessionId: PEOPLE.member.sid,
      endedAt: now,
      endedWhy: "AI turned off",
    });
  });
}

const isOpen = (key: string) => key in PUBLIC_ALLOWLIST || key in GATED_IN_IMPLEMENTATION;

for (const mode of ["invite_only", "public"] as const) {
  describe(`a member whose session from a host app has ended (${mode})`, () => {
    useAuthzEnv(mode);

    test("is refused by every function off the public allowlist", async () => {
      const gated = (await publicFunctions()).filter(({ key }) => !isOpen(key));
      expect(gated.length).toBeGreaterThan(200);
      const stage = await Stage.open({ prepare: endedSession });
      const wrong: string[] = [];
      for (const entry of gated) {
        const line = summarize(await stage.probe(entry, "member"));
        if (line !== "denied NOT_SIGNED_IN") wrong.push(`${entry.key}: ${line}`);
      }
      expect(wrong).toEqual([]);
    }, 60_000);

    test("gets from the public allowlist what a signed-out caller gets", async () => {
      const stage = await Stage.open({ prepare: endedSession });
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
      const stage = await Stage.open({ prepare: endedSession });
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

  describe(`the same, with chat audiences on (${mode})`, () => {
    useAuthzEnv(mode, { FES_THREAD_AUDIENCES: "on" });

    test("gets no attachment", async () => {
      const stage = await Stage.open({ prepare: endedSession });
      const file = await stage.request("member", ({ rows }) => ({
        path: `/sharing/attachment?messageId=${rows.messages}&attachmentId=file-1`,
      }));
      expect(file).toMatchObject({ status: 401, changed: [], markers: [] });
    });
  });
}
