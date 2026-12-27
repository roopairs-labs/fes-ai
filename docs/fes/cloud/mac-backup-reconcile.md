# Mac backup branches: what `main` already has

On December 26, 2026, David pushed 23 branches named `mac-backup/*` from his Mac. This report says whether each one's work is already in `main`. Everything was compared with `main` at 86b7d5b.

## Result

- **22 branches have nothing to port.** Eight are in `main` as they were. Fourteen are in `main` in a reworked form.
- **One branch had finished work that `main` lacked.** `skill-install-recheck` makes store installs re-check the member's workspace seat before saving. The skill store part is [fes-ai#2](https://github.com/roopairs-labs/fes-ai/pull/2). The integration store part is with the integrations thread.
- **None of the 23 is rollback work.** The upload rollback build is on another branch and [needs a decision](#rollback-work).
- **Don't merge any of these branches directly.** All 23 are behind `main`, and 17 of them share no history with it. In 11 of those 17, the Orders and Requests backend has none of the per-member access checks that `main` makes today. Taking their copies of those files would remove the checks.

No branch was changed or deleted.

## The branches

- **As is** means every line of code the branch added is still in `main`. A few documentation lines may have been reworded.
- **Reworked** means the work went into `main` and some of its lines were changed, before or after it landed.
- Hashes marked "on `main`" are in `main`'s own history. The others are older. `main` was restarted on December 24 as one large commit, 594446e, and the work from before that is still reachable from `origin/fes/upload-lifecycle`.
- The test column shows what happened when the branch's own test files were run, unchanged, against `main`'s code. The failures are explained in the next section.

All last commits are from December 24, 2026, Pacific time.

| Branch | Last commit | What it contains | Verdict | Where it is in `main` | Its tests on `main` |
|---|---|---|---|---|---|
| `chat-inputs` | 6dae49d, 10:52 | Sends keep only storage ids. Reference images are fetched safely. | Reworked | b651a23 on `main`, same patch. 8a37fa8 then changed some lines. | 192 pass |
| `chat-inputs-2` | 16722b2, 11:15 | Prompt links come only from storage. Provider error text is capped. | Reworked | 8a37fa8 on `main`. One regular expression is written differently but matches the same input. | 47 pass |
| `chat-onboarding` | 1288c1a, 01:43 | Sidebar setup on the home chat and in Settings | Reworked | e785f24, e4b50d2 and 3febf0d, same patches. Later changed by 8fda83c, bb2ed6c, a82fe62, e12087f and 38b36ba. | 25 pass, 13 fail |
| `composio-pinning-backup` | 1e2a28f, 04:29 | First draft of tying a Composio session to one connected account | Reworked | Its five commits became dcc44ff. f68de39 and 8d3591d extended it. | 66 pass, 17 fail |
| `composio-session-config` | 4142b5f, 08:36 | Composio Instant off. Store listings enabled for Tool Router. | As is | dff37de and d8844c7 on `main`, same patches. | 82 pass |
| `connector-server-cap` | 7067cf7, 10:28 | Connectors count toward the 25-server cap | As is | 2b21d93 on `main`, same code on a newer base. | 8 pass |
| `convex-tool-pins` | 8c50278, 00:16 | One verified way to install the Convex agent skills | As is | 7a5c915, same patch. | No tests |
| `form-account-scope` | bf9b0de, 02:04 | Unsent forms and opened requests stay with the person who opened them | Reworked | ffeb7b1, same patch. The Requests part was rebuilt in f3c73d8 and 32a0f25. | 45 pass, 3 fail, 1 file can't load |
| `locked-blank-prompt` | 94220a7, 08:29 | A locked chat turn with nothing to answer gets a plain error | As is | 2e2d17c on `main`, same code on a newer base. | 78 pass |
| `member-module-ui` | 058fb8b, 02:07 | Orders and Requests pages need module access | Reworked | 2604dff, same patch. Later changed by af7f3cf, 5cfa976, 2cd5494 and 32a0f25. | 18 pass, 2 fail |
| `module-access-editor` | bcd7d77, 02:07 | Access dialog for each team member | Reworked | 72c1be9, same patch. Later changed by 2cd5494 and 79e0594. | 1 file can't load |
| `module-preferences` | 3c4ca94, 01:43 | Saves each member's sidebar choices | Reworked | e785f24 and 8fda83c, same patches. Later changed by a82fe62. | 20 pass |
| `oauth-listener-origin` | 6ea8393, 10:12 | Sign-in results count only from the app's or Convex's own origin | As is | 38c0725 on `main`, same patch. | 8 pass |
| `order-uncertain` | 6c37097, 02:23 | A waiting order request is picked up again instead of filed twice | Reworked | c87f09a, same patch. Later changed by 5ec98c6, 2a89011, 51f217c and b5bc94b. | 15 pass |
| `orders-recovery-list` | 1294c2d, 01:27 | Owners see abandoned checkouts in the Orders list | Reworked | 96f6daa, same patch. Later changed by 14ed753 and 4085afa. | 49 pass, 5 fail |
| `service-form` | ac44194, 04:03 | Service form starts with the ZIP and brand from the search | Reworked | 4906be0, same patch. Later changed by b5cbbca, then on `main` by 85545b0 and 57d0f96. | 8 pass |
| `service-guard` | 578433c, 04:02 | A status change applies only to the version it was made on | As is | 323e6e7, same patch. | 46 pass |
| `service-log-pages` | bd76e19, 02:24 | The full service log, page by page and by status | Reworked | 32a0f25, same patch. Later changed by 323e6e7. | 31 pass, 2 fail |
| `service-request-retry` | 3caa607, 02:08 | Saved service cards can be retried without a duplicate job | Reworked | af7f3cf, the same change plus module access checks. Later changed by 7be489b and 4906be0, then on `main` by 424a73a. | 30 pass, 4 fail |
| `skill-install-recheck` | 82b274e, 01:54 | Store installs re-check the member's seat before saving | **Missing** | Not in `main`. Being shipped now. | 4 pass, 2 fail |
| `slow-reply-check` | acfca42, 01:03 | A test that losing access stops a slow reply | As is | 733cca9 and a095359, same patches. | 4 pass |
| `turn-denial-wins` | 0460318, 00:24 | A late approval can't restart a turn that an access check ended | As is | 878feee, same patch. | 6 pass |
| `workspace-module-access` | e11d986, 02:04 | Admins turn Orders and Requests on or off per member | Reworked | 4085afa, same patch. Later changed by d90e9c2. | 13 pass |

## Why some of the old tests fail on `main`

In total, 795 tests passed, 48 failed and two files couldn't load. Two of the failures, in `skill-install-recheck`, are the missing seat check. The rest come from changes `main` made on purpose:

- **`chat-onboarding` (13):** one checks wording that 38b36ba replaced. Twelve save sidebar choices without naming the workspace. `main` requires it, so that a late save can't land in the wrong workspace (8fda83c).
- **`composio-pinning-backup` (17):** 16 expect the draft's cleanup design. `main` keeps a durable cleanup queue and asks Composio to revoke access before it deletes an account (dcc44ff, f68de39, 8d3591d). One compares a hand-kept list of ownership checks that has grown since.
- **`form-account-scope` (3, and one file that can't load):** two check old wording, and one expects a receipt total of zero to be refused. `main` has accepted that since 7c606ae. The file that can't load uses helpers that were removed when the Requests page was rebuilt.
- **`member-module-ui` (2):** one checks old wording (235b7b7). One expects less detail in the access result than `main` returns (2cd5494).
- **`module-access-editor` (one file that can't load):** it uses a helper that 79e0594 removed to keep member names out of late notifications.
- **`orders-recovery-list` (5):** the same three as `form-account-scope`. The other two lack the profile record that `main` now reads a person's name from.
- **`service-log-pages` (2) and `service-request-retry` (4):** two in each change a status without saying which version they saw. `main` refuses that, which is the `service-guard` work. The other two in `service-request-retry` check old wording and a button that now needs module access (2604dff).

## Tests that exist only on these branches

The branches added 213 tests, and 204 are in `main` under the same title. The other nine:

- **Three in `skill-install-recheck`** ship with the seat check.
- **Three in `composio-pinning-backup`** cover the draft's way of revoking access. `connectors/connectors.test.ts` tests the same cases against `main`'s version.
- **Two in `form-account-scope`** cover the helper that forgot an opened request when the person or workspace changed. `main` now resets the whole Requests panel instead, and has no direct test for that.
- **One in `module-access-editor`** expects a late failure notice to name the member. `main` dropped the name on purpose in 79e0594.

## Rollback work

There is no `mac-backup/upload-*` branch. Two other branches hold related upload work, and neither was merged.

### `fes/upload-lifecycle-rollback` needs a decision

`docs/fes/convex-standard.md` calls this branch the only approved fallback if the upload work has to be backed out. It is one commit, 4a359d9, which stops the app from deleting uploaded files when a chat is locked or purged, or when a queued turn lets go of a file. Its own message says never to merge it into `main`.

It is probably no longer usable:

- It predates the restart of `main`, so it lacks about 8,500 lines added since then across 114 files in the backend and web app.
- `main` now stores fields the branch doesn't know, such as `clientSendId` on messages. Convex checks stored data against the schema on deploy, so it would probably refuse this build.

**Recommendation:** stop treating the branch as the fallback and use the switch `main` already has. Setting the Convex variable `FES_UPLOAD_REFERENCE_DELETES` to `off` stops the same deletions without a deploy. If a build with deletions off in code is still wanted, make the one-line change on top of current `main`. Either way, `docs/fes/convex-standard.md` needs updating.

### `wip/upload-limits-wip-backup` is out of date

Its one unique commit, 4fba16d, is unfinished work that keeps a replaced logo's file while a chat or listing still shows it. `main` took a simpler route in 6715f79 and never deletes logo or banner files. There is nothing to port.

## Follow-ups

1. **Seat check on integration installs:** `packages/backend/convex/integrationStore.ts`, with the integrations thread.
2. **Upload fallback:** decide as above, then update `docs/fes/convex-standard.md`.
3. **Install error wording:** `errorText` in `apps/v2/lib/integrations-data.ts` doesn't read the message from errors that carry a code. A refused install shows "Couldn't install that. Try again." instead of the reason.
4. **Twilio connector:** `packages/backend/convex/connectors/catalog.ts` still offers Twilio. A December 24 note in `composio-pinning-backup` says it can't connect until Composio has a custom sign-in setup for it. Check whether that is still true, then add the setup or remove Twilio.
5. **Requests panel reset:** add a test that an opened request closes when the signed-in person or workspace changes, for `apps/v2/components/requests/requests-view.tsx`.

## How this was checked

- **Commits:** 35 commits exist only on these branches. By patch content, 22 match a commit in `main`'s line exactly and four were adjusted before landing. Nine have no match: the five Composio draft commits and the four seat check commits.
- **Lines:** added lines that `main` no longer has were traced to the commits that replaced them.
- **Tests:** each branch's own test files were run against `main`'s code, and test titles were compared.
- **Second look:** four read-only subagents judged the branches by behavior without being told these verdicts. A usage limit stopped them before their final reports. Their notes up to that point agree on which branches are in `main` and which one was missing, and one of them reproduced the missing seat check separately. The modules and onboarding threads also checked four of the branches and found nothing to port.
- **Secrets:** gitleaks found nothing in the commits unique to these branches.

**Not checked:** nothing was tried in the running app, no production data was read, and the rollback build was not deployed anywhere.
