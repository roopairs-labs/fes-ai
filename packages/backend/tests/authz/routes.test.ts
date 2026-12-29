import { describe, expect, test } from "bun:test";

import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import {
  as,
  newBackend,
  PEOPLE,
  useAuthzEnv,
  type AccessMode,
  type ActorName,
  type Backend,
} from "./lib/backend";
import { Stage, type RouteCall } from "./lib/probe";
import { hmac } from "./lib/sign";
import { surface } from "./lib/surface";
import { seedWorld, type World } from "./lib/world";

/* The HTTP routes. Anyone on the internet can send them a request, and most
   are called by a provider or a plain browser redirect, so each has a
   credential of its own: a session, a one-use upload ticket, the state of a
   sign-in, or a signature. Every route is called without it as each kind of
   caller, and must refuse and leave no trace. Then the ones a browser or a
   provider calls are used properly, so a refusal is known to mean something. */

const MODES: readonly AccessMode[] = ["invite_only", "public"];
const NO_SEAT: readonly ActorName[] = ["pending", "invited", "removed"];
const SEATED: readonly ActorName[] = ["member", "admin", "owner"];
const CALLERS: readonly ActorName[] = ["visitor", ...NO_SEAT, ...SEATED];

type Statuses = { visitor: number; noSeat: number; seated: number };
type Route = {
  request: (world: World) => RouteCall;
  answers: number | Record<AccessMode, Statuses>;
  /** What the page or body says, where the status alone doesn't refuse. */
  says?: string;
};

const post = (path: string, body: unknown, headers: Record<string, string> = {}): RouteCall => ({
  path,
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});
const preflight = (path: string): Route => ({
  request: () => ({ path, method: "OPTIONS" }),
  answers: 204,
});

const DEPLOYED = { payload: { target: "production", deployment: { meta: { githubCommitSha: "abc1234" } } } };
const EXPIRED = { type: "composio.connected_account.expired", data: { id: "account-1" } };
const RENAMED = {
  type: "user.updated",
  data: {
    id: PEOPLE.member.subject,
    updated_at: Date.now() + 60_000,
    primary_email_address_id: "email-1",
    email_addresses: [
      { id: "email-1", email_address: "new@authz.test", verification: { status: "verified" } },
    ],
  },
};

const ROUTES: Readonly<Record<string, Route>> = {
  // Closed for everyone while chat audiences are off.
  "GET /sharing/attachment": {
    request: ({ rows }) => ({ path: `/sharing/attachment?messageId=${rows.messages}&attachmentId=file-1` }),
    answers: 404,
  },
  "POST /uploads/file": {
    request: () => ({ path: "/uploads/file?ticket=made-up", method: "POST", body: "a file" }),
    answers: 403,
  },
  // Retired: old tabs still call it and get an empty answer.
  "POST /assistant-stream": {
    request: () => post("/assistant-stream", { streamId: "made-up" }),
    answers: {
      invite_only: { visitor: 401, noSeat: 403, seated: 205 },
      public: { visitor: 205, noSeat: 205, seated: 205 },
    },
  },
  // Aimed at another member's chat.
  "POST /locked-stream": {
    request: ({ rows }) =>
      post("/locked-stream", {
        threadId: rows.threads,
        assistantId: rows.messages,
        messages: [{ role: "user", content: "Hello" }],
      }),
    answers: {
      invite_only: { visitor: 401, noSeat: 403, seated: 403 },
      public: { visitor: 401, noSeat: 403, seated: 403 },
    },
  },
  // The sign-in pages say what went wrong in a small page, with status 200.
  "GET /mcp/oauth/callback": {
    request: () => ({ path: "/mcp/oauth/callback?code=made-up&state=made-up" }),
    answers: 200,
    says: "This sign-in link was already used or has expired",
  },
  "GET /mcp/oauth/scan-callback": {
    request: () => ({ path: "/mcp/oauth/scan-callback?code=made-up&state=made-up" }),
    answers: 200,
    says: "This sign-in link has expired",
  },
  "GET /composio/oauth/callback": {
    request: ({ rows }) => ({
      path: `/composio/oauth/callback?server=${rows.mcpServers}&attempt=made-up&status=success`,
    }),
    answers: 200,
    says: "match a pending connection",
  },
  // Real events, unsigned.
  "POST /composio/webhook": { request: () => post("/composio/webhook", EXPIRED), answers: 401 },
  "POST /api/deploy-hook": { request: () => post("/api/deploy-hook", DEPLOYED), answers: 401 },
  "POST /api/clerk-webhook": { request: () => post("/api/clerk-webhook", RENAMED), answers: 401 },
  // No host app is registered.
  "POST /host-apps/notice": { request: () => post("/host-apps/notice", {}), answers: 404 },
  "OPTIONS /sharing/attachment": preflight("/sharing/attachment"),
  "OPTIONS /uploads/file": preflight("/uploads/file"),
  "OPTIONS /assistant-stream": preflight("/assistant-stream"),
  "OPTIONS /locked-stream": preflight("/locked-stream"),
};

const groupOf = (caller: ActorName): keyof Statuses =>
  caller === "visitor" ? "visitor" : NO_SEAT.includes(caller) ? "noSeat" : "seated";

test("every route in http.ts is listed here", async () => {
  const { routes } = await surface();
  expect(routes.map(({ method, path }) => `${method} ${path}`).sort()).toEqual(Object.keys(ROUTES).sort());
});

for (const mode of MODES) {
  describe(`a route called without its credential (${mode})`, () => {
    useAuthzEnv(mode);

    for (const [name, { request, answers, says }] of Object.entries(ROUTES)) {
      test(`${name} refuses everyone and leaves no trace`, async () => {
        const stage = await Stage.open({ full: true });
        for (const caller of CALLERS) {
          const { status, outcome, markers, changed, egress, scheduled } = await stage.request(caller, request);
          const expected = typeof answers === "number" ? answers : answers[mode][groupOf(caller)];
          expect({ caller, status, markers, changed, egress, scheduled }).toEqual({
            caller,
            status: expected,
            markers: [],
            changed: [],
            egress: [],
            scheduled: [],
          });
          if (says) expect(outcome.kind === "ok" && String(outcome.value)).toContain(says);
        }
      });
    }
  });

  describe(`an upload ticket (${mode})`, () => {
    useAuthzEnv(mode);

    /** What the composer does: ask for a link, then send the file with no session. */
    async function ticket(t: Backend, person: "member" | "removed") {
      const url = new URL(await as(t, person).mutation(api.messages.generateAttachmentUploadUrl, {}));
      return `${url.pathname}${url.search}`;
    }
    const send = async (t: Backend, path: string) =>
      (await t.fetch(path, { method: "POST", body: "a file" })).status;
    const uploads = (t: Backend) =>
      t.run(async (ctx) => (await ctx.db.query("uploads").collect()).map((row) => row.userId));
    const files = (t: Backend) =>
      t.run(async (ctx) => (await ctx.db.system.query("_storage").collect()).length);

    test("stores one file, for the person who asked for it", async () => {
      const t = newBackend();
      await seedWorld(t);
      const before = await uploads(t);
      const path = await ticket(t, "member");
      expect(await send(t, path)).toBe(200);
      expect(await uploads(t)).toEqual([...before, PEOPLE.member.subject]);
      const stored = await files(t);
      expect(await send(t, path)).toBe(403);
      expect(await files(t)).toBe(stored);
    });

    test("is worth nothing after an hour", async () => {
      const t = newBackend();
      await seedWorld(t);
      const path = await ticket(t, "member");
      const stored = await files(t);
      await t.run(async (ctx) => {
        for (const row of await ctx.db.query("uploadTickets").collect()) {
          await ctx.db.patch(row._id, { expiresAt: Date.now() - 1 });
        }
      });
      expect(await send(t, path)).toBe(403);
      expect(await files(t)).toBe(stored);
    });
  });

  describe(`a webhook (${mode})`, () => {
    useAuthzEnv(mode);

    const now = () => Math.floor(Date.now() / 1000);
    const env = (name: string) => process.env[name]!;

    /** Each provider's own signature over the body, as its documentation gives it. */
    const HOOKS = {
      "/api/deploy-hook": {
        event: DEPLOYED,
        table: "deployment",
        sign: async (body: string) => ({
          "x-vercel-signature": await hmac("SHA-1", env("VERCEL_WEBHOOK_SECRET"), body, "hex"),
        }),
      },
      "/composio/webhook": {
        event: EXPIRED,
        table: "composioWebhookEvents",
        sign: async (body: string, at: number) => ({
          "webhook-id": "event-1",
          "webhook-timestamp": String(at),
          "webhook-signature": `v1,${await hmac("SHA-256", env("COMPOSIO_WEBHOOK_SECRET"), `event-1.${at}.${body}`, "base64")}`,
        }),
      },
      "/api/clerk-webhook": {
        event: RENAMED,
        table: "clerkUsers",
        sign: async (body: string, at: number) => ({
          "svix-id": "event-1",
          "svix-timestamp": String(at),
          "svix-signature": `v1,${await hmac("SHA-256", atob(env("CLERK_WEBHOOK_SECRET").slice("whsec_".length)), `event-1.${at}.${body}`, "base64")}`,
        }),
      },
    } as const;

    for (const [path, { event, table, sign }] of Object.entries(HOOKS)) {
      const deliver = async (headers: (body: string) => Promise<Record<string, string>>) => {
        const body = JSON.stringify(event);
        const signed = await headers(body);
        const stage = await Stage.open();
        const { status, changed } = await stage.request("visitor", () => ({
          path,
          method: "POST",
          body,
          headers: signed,
        }));
        return { ok: status < 300, wrote: changed.some((line) => line.startsWith(`${table}:`)) };
      };

      test(`${path} acts on an event its provider signed`, async () => {
        expect(await deliver((body) => sign(body, now()))).toEqual({ ok: true, wrote: true });
      });

      test(`${path} ignores a signature made for another body`, async () => {
        expect(await deliver(() => sign(JSON.stringify({ type: "other" }), now()))).toEqual({
          ok: false,
          wrote: false,
        });
      });

      // Vercel's signature carries no time.
      if (path !== "/api/deploy-hook") {
        test(`${path} ignores an event signed ten minutes ago`, async () => {
          expect(await deliver((body) => sign(body, now() - 600))).toEqual({ ok: false, wrote: false });
        });
      }
    }
  });

  describe(`the attachment download with chat audiences on (${mode})`, () => {
    useAuthzEnv(mode, { FES_THREAD_AUDIENCES: "on" });

    async function download(caller: ActorName) {
      const t = newBackend();
      const { rows } = await seedWorld(t);
      const messageId = rows.messages as Id<"messages">;
      await t.run(async (ctx) => {
        const storageId = await ctx.storage.store(new Blob(["the file"], { type: "text/plain" }));
        await ctx.db.patch(messageId, {
          attachments: [{ id: "file-1", storageId, name: "note.txt", type: "text/plain", size: 8 }],
        });
      });
      const response = await as(t, caller).fetch(`/sharing/attachment?messageId=${messageId}&attachmentId=file-1`);
      return { status: response.status, file: (await response.text()) === "the file" };
    }

    test("gives a private chat's file to its owner and nobody else", async () => {
      expect(await download("victim")).toEqual({ status: 200, file: true });
      expect(await download("visitor")).toEqual({ status: 401, file: false });
      for (const caller of NO_SEAT) expect(await download(caller)).toEqual({ status: 403, file: false });
      for (const caller of SEATED) expect(await download(caller)).toEqual({ status: 404, file: false });
    });
  });

  describe(`the locked chat stream (${mode})`, () => {
    useAuthzEnv(mode);

    /** Asks for the reply in one member's locked chat, naming an attempt that is over.
        Only the owner gets as far as being told so (409). */
    async function ask(caller: ActorName) {
      const t = newBackend();
      const { rows } = await seedWorld(t);
      const threadId = rows.threads as Id<"threads">;
      const assistantId = rows.messages as Id<"messages">;
      await t.run(async (ctx) => {
        const lock = { version: 1, salt: "salt", iterations: 1, passwordWrapped: "key", recoveryWrapped: "key" };
        await ctx.db.patch(threadId, { lock });
        await ctx.db.patch(assistantId, { role: "assistant", status: "streaming", lockedAttemptId: "attempt-2" });
      });
      const { path, ...init } = post("/locked-stream", {
        threadId,
        assistantId,
        attemptId: "attempt-1",
        model: "Auto",
        messages: [{ role: "user", content: "Hello" }],
      });
      return (await as(t, caller).fetch(path, init)).status;
    }

    test("answers the chat's owner and nobody else", async () => {
      expect(await ask("victim")).toBe(409);
      expect(await ask("visitor")).toBe(401);
      for (const caller of [...NO_SEAT, ...SEATED]) expect(await ask(caller)).toBe(403);
    });
  });
}

describe("an upload ticket and a seat", () => {
  useAuthzEnv("invite_only");

  test("a ticket stops working when its owner's seat ends", async () => {
    const t = newBackend();
    const { seats } = await seedWorld(t);
    const url = new URL(await as(t, "member").mutation(api.messages.generateAttachmentUploadUrl, {}));
    await t.run((ctx) => ctx.db.patch(seats.member, { status: "removed" }));
    const count = () => t.run(async (ctx) => (await ctx.db.system.query("_storage").collect()).length);
    const before = await count();
    const response = await t.fetch(`${url.pathname}${url.search}`, { method: "POST", body: "a file" });
    expect(response.status).toBe(403);
    expect(await count()).toBe(before);
  });
});
