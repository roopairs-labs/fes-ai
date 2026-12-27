# Beta agent tooling

Agent skills and tool decisions for the private beta work (admission gate, tenant authorization, procurement). Source review: the beta core sources review of Dec 23, 2026, section 5.

## TL;DR

- Fourteen skills install as **local-only copies**: two Clerk skills and twelve Convex skills listed below.
- Four more are pinned as **reference-only**: `next-dev-loop`, `ai-sdk`, `composio`, `universal-checkout` (Zinc). Agents read them on purpose. They are not auto-discovered.
- The repo tracks only the pin manifest and the fetch script. Fetched files are gitignored, so nothing third-party is redistributed.
- No CLI, MCP server, global tool or executable is installed. No env file is written.

## Install the local copies

```bash
bun scripts/agent-skills/sync.ts install              # the 14 installed skills
bun scripts/agent-skills/sync.ts install --reference  # also the reference-only skills
bun scripts/agent-skills/sync.ts verify --reference   # exit 0 only if every file matches its pin
```

The script reads `scripts/agent-skills/manifest.json`. For each skill it downloads each pinned file from `raw.githubusercontent.com/<repo>/<commit>/...`, checks its sha256 against the manifest, and stops on any mismatch. It writes installed skills to `.agents/skills/<name>/` with a `.claude/skills/<name>` symlink. It writes reference skills to `.agents/reference-skills/<name>/`, which no agent harness scans.

The script downloads text and writes files. It runs nothing it downloads. It refuses a pin whose name is already in `skills-lock.json`, so it cannot overwrite a tracked skill.

To move a pin, change `commit` in the manifest, run `bun scripts/agent-skills/sync.ts lock` to re-hash the files at that commit, read the diff of the fetched files, then commit the manifest.

## Pins

| Skill | Source | Mode | License | Use here |
| --- | --- | --- | --- | --- |
| `clerk-nextjs-patterns` | `clerk/skills@2daa3320d35ce7093159b0abbd7bef37fd2da871` (Dec 18) | install | MIT per SKILL.md frontmatter, no repo LICENSE file | `proxy.ts` with bare `clerkMiddleware()`, `auth.protect()` per page, route handler and Server Function. Next-side UX only. Convex stays the security boundary. |
| `clerk-testing` | same commit | install | same | Playwright sign-in E2E. Dev-instance keys only. Do **not** run its `npx clerk@latest init` step: it creates a Clerk app and writes keys to an env file. |
| `convex-test` | `convex/agent-skills@d06f2e4ec07e4db6369b23977b979fcbc16eba62` (Dec 16) | install | Apache-2.0 | `t.withIdentity()` permutations for signed-out, nonmember, member, removed member and cross-workspace cases. A mock: it proves nothing about real Clerk issuer, audience or token refresh. |
| `convex-authz` | same commit | install | Apache-2.0 | Use its step 1 scan (four shapes) as the audit baseline. Harden with the FES guard wrappers in `packages/backend/convex`, not the skill's new `convex/model/auth.ts`. It cites a `convex-expert` skill that is not pinned. |
| `next-dev-loop` | `vercel/next.js@46c033cb2c37951619da504119372750b0b1e67d` (Dec 9, last commit on `skills/next-dev-loop`) | reference | MIT | Not usable here. It requires a running `next dev` (forbidden by `CLAUDE.md`) and a global `npm i -g agent-browser`. Kept for the `/_next/mcp` tool list and the verification checklist. |
| `ai-sdk` | `vercel/ai@824f1f5723836014d0774dc78e60d89ec3521067` (Dec 18) | reference | Apache-2.0 | API lookups against the installed `ai` package docs. FES routes models through OpenRouter. Ignore its AI Gateway setup and model-list steps, and do not add packages from it. |
| `composio` | `ComposioHQ/composio@6751e8affdeca1f95626d22ece7a2957d8314c03` (Dec 9) | reference | MIT | Platform (sessions) guidance for the existing Composio integration (`docs/fes/research/composio.md`). No Composio CLI, no `composio login`, no `composio dev init`. |
| `universal-checkout` | `zincio/skills@58312f95ad6d4bded8e56423369521e8a2c38131` (Dec 20) | reference | MIT | Zinc request and status shapes only. Never follow its steps: it mints sandbox keys, requests a live key and places real, paid orders. The FES adapter is sandbox-only (`zn_test_`, see `zinc-integration.md`). |

Not pinned: Zinc's eleven per-retailer skills (same lifecycle as `universal-checkout`), `clerk-orgs` (Organizations are out of scope for this beta), and Vercel's `vercel-cli` skill (deploys are human-gated).

## One Convex skill set

The manifest pins 12 skills to [convex/agent-skills at d06f2e4](https://github.com/convex/agent-skills/tree/d06f2e4ec07e4db6369b23977b979fcbc16eba62/skills). Use the root install for both the app and backend. The root skills-lock.json is reserved for unrelated tracked skills. The two copies from upstream Whirl were removed from this branch. Do not run ai-files install/update: the 1.45 CLI would import the full upstream set and retain obsolete entries.

- Design: convex, convex-docs, convex-design, convex-suggest, convex-agent, convex-crons.
- Review: convex-authz, convex-reviewer, convex-test, convex-verify.
- Change planning: convex-migrate, convex-deploy-guard.

Do not launch dev servers, push a deployment to prove a change, install dependencies, seed a cloud database, or change credentials because a skill suggests it. Use the project guard and the in-memory tests. This rule is about the shared cloud deployments: a throwaway Convex backend on your own machine, with made-up values, is fine. Work from matching docs for the installed runtime. The skill pin is not a runtime upgrade. Do not run the 1.45.0 MCP: production target checks changed in 1.51.2. A future MCP needs a separate local deployment or dev-only credentials, 1.52.0 or later reviewed CLI, no production flags, and disabled data, run, runOneoffQuery, logs, envGet, envList, envSet and envRemove tools. Check the available tools and target before use. Flags alone are not an account boundary.

## MCP and CLI decisions

| Tool | Decision | Reason |
| --- | --- | --- |
| Clerk CLI `4.8.0` | Not installed. A human may run `npx clerk@4.8.0 doctor` with dev keys. | It also mutates API and config. Never `--fix` or `init` from an agent. |
| Clerk MCP (`mcp.clerk.com`) | Deferred | It acts as the signed-in user in the selected workspace. Revisit only with an isolated low-privilege dev workspace. |
| `@clerk/agent-toolkit` | Skip | It gives an in-app agent Backend API authority. It does not check auth correctness. |
| Convex CLI | Existing workspace dependency, run from `packages/backend` | For agents: codegen, and a throwaway local backend with made-up values. On a cloud deployment, no `deploy` and no env edits. |
| Convex MCP | Not configured | Default tools write to dev and read some prod metadata. If enabled later: dev-scoped credential, `--disable-tools` for `run`, `data`, `logs`, `runOneoffQuery` and env tools. |
| Vercel CLI `69.1.0` | CI only | Pinned in `.github/workflows`. No agent deploys. |
| Vercel MCP | Deferred | Serves account and deployment data. Revisit only for approved nonprod scope. |
| Zinc MCP (`mcp.zinc.com`) | Not added | It signs in as a Zinc account and can place orders and top up the wallet. |
| Composio CLI | Not installed | The integration uses raw `fetch` against the v3 API. |

## Verification record

Original eight-pin check, Dec 23, 2026, on branch `fes/beta-procurement`:

- Every pinned commit resolved through the GitHub API.
- `install --reference` then `verify --reference`: 24 files, all sha256 matches, exit 0.
- Each fetched file's `git hash-object` matched the blob sha in the GitHub tree at its pinned commit: 24 of 24.
- `verify` exits 1 on a modified file and on an extra file. A re-run of `install` restores both.
- A second `lock` run left `manifest.json` byte-identical.

Dec 24, 2026, consolidated pins: 12 upstream Convex blobs matched their Git IDs. A fresh install with no existing skill directories verified all 34 files across 14 active and 4 reference skills. Missing installs, a changed file and an extra file all failed verification. No server or production credential was used by the installer.
