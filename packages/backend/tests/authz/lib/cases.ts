import { describe, expect, test } from "bun:test";
import { makeFunctionReference } from "convex/server";

import {
  as,
  attempt,
  cancelScheduled,
  egressAttempts,
  newBackend,
  useAuthzEnv,
  type AccessMode,
  type ActorName,
  type Backend,
  type Outcome,
} from "./backend";
import { surface } from "./surface";
import { changes, markersIn, seedWorld, SENTINEL, snapshot, type World } from "./world";

/* Focused checks: one function, aimed at a real row, called as everyone.

   A refusal only means something if the same call works for the person who
   may make it, so every case starts with that control. Everyone else must
   be refused the way the case says, see none of the seeded text, change
   nothing, schedule nothing and reach no provider. Runs in both access
   modes. Callers seated in another workspace belong to tests/isolation. */

export const EMPTY = "(empty answer)";

/** Text for a seeded field, so an answer that carries it is caught. */
export const mark = (name: string) => `${SENTINEL}${name}`;

export type Case = {
  /** "module/path:function". */
  key: string;
  /** What this case adds over another case for the same function. */
  name?: string;
  /** Rows this case needs beyond the seeded world. Returns the arguments. */
  args: (t: Backend, world: World) => Promise<Record<string, unknown>> | Record<string, unknown>;
  /** Who may make this call. The first one is the control. */
  allowed: readonly [ActorName, ...ActorName[]];
  /** Markers the control's answer must carry, as "table.field". */
  shows?: readonly string[];
  /** Changes the control must make, as "table: added|changed|removed". */
  changes?: readonly string[];
  /** Outbound hosts the control must try to reach (every request is blocked). */
  reaches?: readonly string[];
  /** How a signed-in caller who may not is refused: a code, a message, or EMPTY. */
  refusal: string | Partial<Record<ActorName, string>>;
  /** Signed-out callers in public mode, when not a sign-in refusal. */
  signedOut?: string;
  /** What anyone may see in the answer or error (global settings). */
  publicMarkers?: readonly string[];
  env?: Record<string, string | undefined>;
};

const NO_SEAT: readonly ActorName[] = ["pending", "invited", "removed"];
const EVERYONE: readonly ActorName[] = ["visitor", ...NO_SEAT, "member", "admin", "owner", "victim"];
const MODES: readonly AccessMode[] = ["invite_only", "public"];

type Seen = {
  outcome: Outcome;
  markers: string[];
  changed: string[];
  egress: string[];
  scheduled: string[];
};

async function run(testCase: Case, actor: ActorName): Promise<Seen> {
  const entry = (await surface()).entries.find((candidate) => candidate.key === testCase.key);
  if (!entry) throw new Error(`authz case: no function ${testCase.key}`);
  const t = newBackend();
  const world = await seedWorld(t);
  const args = await testCase.args(t, world);
  await cancelScheduled(t);
  const before = await snapshot(t);
  const egressBefore = egressAttempts().length;
  const who = as(t, actor);
  const outcome = await attempt(() => {
    if (entry.kind === "query") return who.query(makeFunctionReference<"query">(entry.key), args);
    if (entry.kind === "mutation") {
      return who.mutation(makeFunctionReference<"mutation">(entry.key), args);
    }
    return who.action(makeFunctionReference<"action">(entry.key), args);
  });
  const scheduled = await cancelScheduled(t);
  const said =
    outcome.kind === "ok" ? outcome.value : outcome.kind === "error" ? outcome.message : outcome.code;
  return {
    outcome,
    markers: [...markersIn(said)].sort(),
    changed: changes(before, await snapshot(t)).filter(
      (line) => !line.startsWith("_scheduled_functions"),
    ),
    egress: egressAttempts().slice(egressBefore),
    scheduled,
  };
}

/** The refusal in one word: a code, the error text, EMPTY, or what leaked through. */
function refusalOf({ outcome }: Seen): string {
  if (outcome.kind === "denied") return outcome.code;
  if (outcome.kind === "error") return outcome.message;
  return outcome.empty ? EMPTY : `returned ${JSON.stringify(outcome.value)?.slice(0, 200)}`;
}

const isSignInRefusal = (text: string) => /^(NOT_SIGNED_IN|Not authenticated|Sign in\b)/.test(text);

function expectedRefusal(testCase: Case, mode: AccessMode, actor: ActorName): string {
  if (mode === "invite_only" && actor === "visitor") return "NOT_SIGNED_IN";
  if (mode === "invite_only" && NO_SEAT.includes(actor)) return "NOT_A_MEMBER";
  if (typeof testCase.refusal === "string") return testCase.refusal;
  const text = testCase.refusal[actor];
  if (text === undefined) throw new Error(`authz case ${testCase.key}: say how ${actor} is refused`);
  return text;
}

/** In invite_only mode the seat gate comes first, whatever the case allows. */
function mayCall(testCase: Case, mode: AccessMode, actor: ActorName): boolean {
  if (mode === "invite_only" && (actor === "visitor" || NO_SEAT.includes(actor))) return false;
  return testCase.allowed.includes(actor);
}

export function runCases(title: string, cases: readonly Case[]) {
  for (const mode of MODES) {
    describe(`${title} (${mode})`, () => {
      for (const testCase of cases) {
        const label = testCase.name ? `${testCase.key}: ${testCase.name}` : testCase.key;
        describe(label, () => {
          useAuthzEnv(mode, testCase.env);

          test("works for the person who may", async () => {
            const [control] = testCase.allowed;
            const seen = await run(testCase, control);
            // A call that reaches a provider fails there: the harness blocks it.
            if (!testCase.reaches) {
              const refused = seen.outcome.kind === "ok" ? null : refusalOf(seen);
              expect({ actor: control, refused }).toEqual({ actor: control, refused: null });
            }
            const { shows = [], changes: makes = [], reaches = [] } = testCase;
            if (shows.length + makes.length + reaches.length === 0) {
              throw new Error(`authz case ${label}: say what the control shows, changes or reaches`);
            }
            const saw = {
              shows: seen.markers,
              changes: seen.changed,
              reaches: seen.egress.map((url) => new URL(url).host),
            };
            const missing = {
              shows: shows.filter((marker) => !saw.shows.includes(marker)),
              changes: makes.filter((change) => !saw.changes.includes(change)),
              reaches: reaches.filter((host) => !saw.reaches.includes(host)),
            };
            expect({ missing, saw }).toEqual({ missing: { shows: [], changes: [], reaches: [] }, saw });
          });

          test("refuses everyone else and leaves no trace", async () => {
            for (const actor of EVERYONE) {
              if (mayCall(testCase, mode, actor)) continue;
              const seen = await run(testCase, actor);
              const refused = refusalOf(seen);
              if (mode === "public" && actor === "visitor") {
                const wanted = testCase.signedOut;
                expect({ actor, refused, ok: wanted ? refused === wanted : isSignInRefusal(refused) }).toEqual({
                  actor,
                  refused,
                  ok: true,
                });
              } else {
                expect({ actor, refused }).toEqual({
                  actor,
                  refused: expectedRefusal(testCase, mode, actor),
                });
              }
              const allowedMarkers = new Set(testCase.publicMarkers ?? []);
              expect({
                actor,
                markers: seen.markers.filter((marker) => !allowedMarkers.has(marker)),
                changed: seen.changed,
                egress: seen.egress,
                scheduled: seen.scheduled,
              }).toEqual({ actor, markers: [], changed: [], egress: [], scheduled: [] });
            }
          });
        });
      }
    });
  }
}

