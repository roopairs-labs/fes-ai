# Developer onboarding

Status: partial. The steps from clone to green CI were run and passed. Running the app is not covered yet. See [what is missing](#what-is-missing).

Every command below ran on 27 December 2026 (UTC) at commit `e0aac3d`, in a bare Ubuntu 24.04 x86_64 container with 4 CPUs. The checks and tests ran with memory capped at 4 GB.

## What you need

- git, curl, unzip and ca-certificates. The bare container had none of the first three.
- Bun 1.4.5, the version [ci.yml](../../../.github/workflows/ci.yml) pins.

The CI steps need no Node, no keys and no accounts.

## Clone and install

```sh
sudo apt-get update && sudo apt-get install -y git curl unzip ca-certificates
curl -fsSL https://bun.sh/install | bash -s "bun-v1.4.5"
export PATH="$HOME/.bun/bin:$PATH"
git clone https://github.com/roopairs-labs/fes-ai.git
cd fes-ai
git switch fes/cloud-integration
bun install --frozen-lockfile
```

The install reported 1136 packages in 17 seconds and left `git status` clean.

## Run what CI runs

Run each command from the folder in its row. Run `bunx next typegen` before the web typecheck, because the route types are generated and not committed.

| Step | Folder | Command | Result | Seconds |
|---|---|---|---|---|
| Route types | `apps/v2` | `bunx next typegen` | passes | 1 |
| Web typecheck | `apps/v2` | `bunx tsc --noEmit` | passes | 22 |
| Backend typecheck | `packages/backend` | `bunx tsc -p convex --noEmit` | passes | 3 |
| Connectors typecheck | `packages/connectors` | `bunx tsc -p . --noEmit` | passes | 1 |
| Web tests | `apps/v2` | `bun test` | 1,086 pass | 5 |
| Backend tests on Bun | `packages/backend` | `bun test tests convex/lockedPolicy.test.ts` | 487 pass, 2 skip | 2 |
| Backend tests on Vitest | `packages/backend` | `bunx vitest run` | 999 pass, 1 skip | 19 |
| Invite-only tests | `packages/backend` | `FES_ACCESS_MODE=invite_only bunx vitest run convex/membership convex/procurement convex/serviceRequests` | 412 pass | 9 |
| Connectors tests | `packages/connectors` | `bun test` | 78 pass | 1 |

## Scan for secrets before every push

The repo is public. This installs the gitleaks version CI uses, on Linux x86_64:

```sh
V=8.30.1; T="gitleaks_${V}_linux_x64.tar.gz"
B="https://github.com/gitleaks/gitleaks/releases/download/v${V}"
mkdir -p ~/.local/bin && cd /tmp
curl -fsSLO "$B/$T" && curl -fsSLO "$B/gitleaks_${V}_checksums.txt"
grep " $T\$" "gitleaks_${V}_checksums.txt" | sha256sum -c - && tar -xzf "$T" -C ~/.local/bin gitleaks
export PATH="$HOME/.local/bin:$PATH"
```

Then, from the repo root, run `bun run secrets:scan`. It scanned 379 commits and found no leaks.

## What CI does not check

These ran in the same container with no environment variables set. All of them exit with an error at `e0aac3d`, so a failure here is not proof that your change broke something.

| Check | Folder | Command | Result |
|---|---|---|---|
| Console typecheck | `apps/console` | `bun run typecheck` | 7 errors, all in `packages/backend/convex/inference.ts` lines 213 to 226. The first says `findLast` needs `lib` set to `es2023` or later. |
| Console build | `apps/console` | `bun run build` | Vite bundles, then the same typecheck fails. |
| Web lint | `apps/v2` | `bun run lint` | 198 errors, 1,971 warnings. |
| Web build | `apps/v2` | `bun run build` | Compiles and typechecks, then stops on `/connect` with `Missing NEXT_PUBLIC_CONVEX_URL`. |
| Convex bindings | `packages/backend` | `bunx convex codegen` | Stops with `No CONVEX_DEPLOYMENT set`. It needs a Convex deployment. |
| Guard formatter | `packages/backend` | `bun scripts/guardPublicFunctions.ts --check` | Lists 5 files. The differences are import wrapping and one builder alias. The coverage test that CI runs, `tests/membershipCoverage.test.ts`, passes. |

The web build also rewrites the tracked file `apps/v2/public/artifact-runtime.js`. Discard that change with `git checkout -- apps/v2/public/artifact-runtime.js`.

## Read the rules in CLAUDE.md

On Linux, `AGENTS.md` is a dead link. It points to `claude.md`, and the file is named `CLAUDE.md`.

## What is missing

- Running the app. It needs a Convex deployment and Clerk keys. [Self-hosting](../../self-hosting.md) and the [env manifest](../env-manifest.md) describe the setup, and neither was checked for this guide.
- A web build with placeholder environment values.
- macOS. Nothing here was run on a Mac.
- The runbooks and `architecture.md` planned next to this file. They are not started.
