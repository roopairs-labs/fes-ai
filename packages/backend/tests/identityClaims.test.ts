import { expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";

/* R9 (docs/fes/convex-standard.md): Clerk's native Convex session token has
   no email or name claims, so email, verification and names come from the
   Svix-verified clerkUsers mirror. A token claim may be read only on the
   exact lines listed below, each of which can only refuse (the token email
   must equal the mirrored address), never grant or label. */

const CONVEX = join(import.meta.dir, "..", "convex");
const CLAIMS = "email|emailVerified|name|givenName|familyName|nickname|preferredUsername";

/** file -> substrings of the only lines allowed to read a claim. */
const ALLOWED_LINES: Record<string, string[]> = {
  "platinum.ts": ["confirmedEmailFor(ctx, identity.subject, identity.email)"],
  "membership/invites.ts": [
    "confirmedEmailFor(ctx, userId, identity.email)",
    "confirmedEmailOrNull(ctx, identity.subject, identity.email)",
  ],
  "membership/access.ts": [
    "confirmedEmailFor(ctx, identity.subject, identity.email)",
    "confirmedEmailOrNull(ctx, identity.subject, identity.email)",
  ],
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

/** Names that hold a Clerk identity in this file: `identity`, anything
 *  assigned from getUserIdentity(), and parameters typed UserIdentity. */
function identityNames(source: string): string[] {
  const names = new Set(["identity"]);
  for (const m of source.matchAll(/(?:const|let|var)\s+(\w+)\s*=\s*(?:await\s+)?\w+\.auth\.getUserIdentity\(\)/g)) {
    names.add(m[1]!);
  }
  for (const m of source.matchAll(/(\w+)\??\s*:\s*(?:UserIdentity|Partial<UserIdentity>)\b/g)) {
    names.add(m[1]!);
  }
  return [...names];
}

/** The patterns that read a claim from one of those names. */
function claimReads(names: string[]): RegExp[] {
  const alt = names.join("|");
  return [
    // identity.email, identity?.name
    new RegExp(`\\b(?:${alt})\\??\\.(?:${CLAIMS})\\b`),
    // identity["email"], identity?.['name']
    new RegExp(`\\b(?:${alt})\\??\\.?\\[\\s*["'\`](?:${CLAIMS})["'\`]\\s*\\]`),
    // const { email } = identity / = await ctx.auth.getUserIdentity()
    new RegExp(`\\{[^}]*\\b(?:${CLAIMS})\\b[^}]*\\}\\s*=\\s*(?:await\\s+)?(?:(?:${alt})\\b|\\w+\\.auth\\.getUserIdentity\\(\\))`),
    // (await ctx.auth.getUserIdentity())?.email
    new RegExp(`getUserIdentity\\(\\)\\)\\??\\.(?:${CLAIMS})\\b`),
  ];
}

test("token email and name claims are read only on the allowed lines", async () => {
  const offenders: string[] = [];
  for (const file of await sources(CONVEX)) {
    const rel = relative(CONVEX, file);
    const source = await readFile(file, "utf8");
    const patterns = claimReads(identityNames(source));
    const allowed = ALLOWED_LINES[rel] ?? [];
    source.split("\n").forEach((line, i) => {
      if (!patterns.some((p) => p.test(line))) return;
      if (allowed.some((snippet) => line.includes(snippet))) return;
      offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
    });
  }
  expect(offenders).toEqual([]);
});

test("the scanner catches aliases, destructuring and bracket access", () => {
  const sample = [
    "const who = await ctx.auth.getUserIdentity();",
    "const mail = who.email;",
    'const n = identity["name"];',
    "const { email, subject } = identity;",
    "const { givenName } = await ctx.auth.getUserIdentity();",
    "const e = (await ctx.auth.getUserIdentity())?.email;",
    "function f(user: UserIdentity) { return user?.familyName; }",
    "const safe = identity.subject;",
  ].join("\n");
  const patterns = claimReads(identityNames(sample));
  const hits = sample.split("\n").filter((line) => patterns.some((p) => p.test(line)));
  expect(hits).toHaveLength(6);
  expect(hits.join("\n")).not.toContain("identity.subject");
});
