import { describe, expect, test } from "bun:test";
import { makeFunctionReference } from "convex/server";

import {
  as,
  attempt,
  cancelScheduled,
  egressAttempts,
  newBackend,
  PLAN_CHECK,
  useAuthzEnv,
  type AccessMode,
  type ActorName,
  type Backend,
  type Outcome,
} from "./backend";
import { surface } from "./surface";
import { changes, markersIn, seedWorld, SENTINEL, snapshot, stable, type World } from "./world";

/* Focused checks: one function, aimed at a real row, called as everyone.

   A refusal only means something if the same call works for the person who
   may make it, so every case starts with that control. Everyone else must
   be refused the way the case says, see none of the seeded text, change
   nothing, schedule nothing and reach no provider, in both access modes. */

export const EMPTY = "(empty answer)";

/** Text for a seeded field, so an answer that carries it is caught. */
export const mark = (name: string) => `${SENTINEL}${name}`;

export type Case = {
  /** "module/path:function". */
  key: string;
  /** Rows this case needs beyond the seeded world. Returns the arguments. */
  args: (t: Backend, world: World) => Promise<Record<string, unknown>> | Record<string, unknown>;
  /** Who may make this call. The first one is the control. */
  allowed: readonly [ActorName, ...ActorName[]];
  /** The control's whole answer, when nothing below tells it from a refusal. */
  gives?: string;
  /** Markers the control's answer must carry, as "table.field". */
  shows?: readonly string[];
  /** Changes the control must make, as "table: added|changed|removed". */
  changes?: readonly string[];
  /** Functions the control must schedule. */
  schedules?: readonly string[];
  /** Outbound hosts the control must try to reach, past the plan check. Those requests are blocked. */
  reaches?: readonly string[];
  /** How a signed-in caller who may not is refused: a code, a message, or EMPTY. */
  refusal: string;
};

const NO_SEAT: readonly ActorName[] = ["pending", "invited", "removed"];
const EVERYONE: readonly ActorName[] = ["visitor", ...NO_SEAT, "member", "admin", "owner", "victim"];
const MODES: readonly AccessMode[] = ["invite_only", "public"];

/** How a signed-out caller is told to sign in. */
const SIGN_IN = /^(NOT_SIGNED_IN|Not authenticated|Sign in\b)/;

/** What a call that did nothing leaves behind. */
export const NOTHING = { shows: [], changes: [], reaches: [], schedules: [] };

/** The answer in one word: a code, the error text, EMPTY, or what came back. */
export function answerOf(outcome: Outcome): string {
  if (outcome.kind === "denied") return outcome.code;
  if (outcome.kind === "error") return outcome.message;
  return outcome.empty ? EMPTY : `returned ${stable(outcome.value).slice(0, 200)}`;
}

/** Makes one call as one person, and reports the answer and everything it did. */
export async function observe(t: Backend, actor: ActorName, key: string, args: Record<string, unknown>) {
  const kind = (await surface()).entries.find((entry) => entry.key === key)?.kind;
  if (!kind) throw new Error(`authz case: no function ${key}`);
  const before = await snapshot(t);
  const egressBefore = egressAttempts().length;
  const who = as(t, actor);
  const outcome = await attempt(() => {
    if (kind === "query") return who.query(makeFunctionReference<"query">(key), args);
    if (kind === "mutation") return who.mutation(makeFunctionReference<"mutation">(key), args);
    return who.action(makeFunctionReference<"action">(key), args);
  });
  const schedules = await cancelScheduled(t);
  const changed = changes(before, await snapshot(t));
  const requests = egressAttempts().slice(egressBefore).filter((url) => url !== PLAN_CHECK);
  return {
    worked: outcome.kind === "ok",
    value: outcome.kind === "ok" ? outcome.value : undefined,
    answer: answerOf(outcome),
    did: {
      shows: [...markersIn(outcome, actor)].sort(),
      changes: changed.filter((line) => !line.startsWith("_scheduled_functions")),
      reaches: requests.map((url) => new URL(url).host),
      schedules,
    },
  };
}

async function run(testCase: Case, actor: ActorName) {
  const t = newBackend();
  const args = await testCase.args(t, await seedWorld(t));
  await cancelScheduled(t);
  return await observe(t, actor, testCase.key, args);
}

/** In invite_only mode the seat gate comes first, whatever the case allows. */
const gated = (mode: AccessMode, actor: ActorName) => mode === "invite_only" && NO_SEAT.includes(actor);

export function runCases(title: string, cases: readonly Case[]) {
  for (const mode of MODES) {
    describe(`${title} (${mode})`, () => {
      for (const testCase of cases) {
        const { key, allowed, gives, refusal } = testCase;
        const { shows = [], changes: makes = [], schedules = [], reaches = [] } = testCase;
        describe(key, () => {
          useAuthzEnv(mode);

          test("works for the person who may", async () => {
            const { worked, answer, did } = await run(testCase, allowed[0]);
            if (!gives && shows.length + makes.length + schedules.length + reaches.length === 0) {
              throw new Error(`authz case ${key}: say what the control gives, shows, changes, schedules or reaches`);
            }
            // A call that reaches a provider fails there: the harness blocks it.
            expect({ answer, worked: worked || reaches.length > 0 }).toEqual({ answer: gives ?? answer, worked: true });
            expect(did).toMatchObject({
              shows: expect.arrayContaining([...shows]),
              changes: expect.arrayContaining([...makes]),
              schedules: expect.arrayContaining([...schedules]),
              reaches: expect.arrayContaining([...reaches]),
            });
          });

          test("refuses everyone else and leaves no trace", async () => {
            for (const actor of EVERYONE) {
              if (allowed.includes(actor) && !gated(mode, actor)) continue;
              const { answer, did } = await run(testCase, actor);
              const refused = gated(mode, actor) ? "NOT_A_MEMBER" : refusal;
              const signedOut = actor === "visitor" && SIGN_IN.test(answer);
              expect({ actor, answer, did }).toEqual({ actor, answer: signedOut ? answer : refused, did: NOTHING });
            }
          });
        });
      }
    });
  }
}
