import { expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";

/* R9 (docs/fes/convex-standard.md): Clerk's native Convex session token has
   no email or name claims, so email, verification and names come from the
   Svix-verified clerkUsers mirror. Token claims may appear only where they
   are listed below, each for a reason that cannot grant or label anything
   on the token's word. */

const CONVEX = join(import.meta.dir, "..", "convex");
const CLAIM = /\bidentity\??\.(email|name|givenName|familyName)\b/;

const ALLOWED: Record<string, string> = {
  // verifiedEmail: a token email only when Clerk marks it verified, used for
  // platform-admin labels; enrollment never reads it.
  "membership/guard.ts": "verifiedEmail helper (emailVerified === true only)",
  // Each passes the token email to confirmedEmailFor as a cross-check: it
  // must equal the mirrored address or the call fails. It can only refuse.
  "platinum.ts": "confirmedEmailFor cross-check",
  "membership/invites.ts": "confirmedEmailFor cross-check",
  "membership/access.ts": "confirmedEmailFor cross-check and stale-token hide",
};

async function sources(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "_generated" && entry.name !== "node_modules") out.push(...(await sources(path)));
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      out.push(path);
    }
  }
  return out;
}

test("token email and name claims are read only where allowed", async () => {
  const offenders: string[] = [];
  for (const file of await sources(CONVEX)) {
    const rel = relative(CONVEX, file);
    if (ALLOWED[rel]) continue;
    const lines = (await readFile(file, "utf8")).split("\n");
    lines.forEach((line, i) => {
      if (CLAIM.test(line)) offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
    });
  }
  expect(offenders).toEqual([]);
});
