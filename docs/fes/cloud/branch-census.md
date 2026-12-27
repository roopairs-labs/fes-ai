# Branch census

**Partial.** Snapshot of 94 remote branches taken Dec 27, 2026, 06:21 UTC, against `origin/main` at 86b7d5b. Nothing was deleted or pushed except this branch.

## What the cloud run should pick up

Nothing from `fes/*` or `wip/*`. This pass found no branch there with work main still needs (the superseded rows were sampled, see Not done).

1. `mac-backup/*` (23 branches) is the only place left to look. Verdicts are in docs/fes/cloud/mac-backup-reconcile.md.
2. `fes/upload-lifecycle-rollback` holds one commit main does not have, on purpose. It is the parked rollback build. Never merge it.

| Verdict | Branches |
|---|---|
| merged | 63 |
| superseded | 5 |
| live | 1, `fes/cloud-integration` |
| live, parked | 1, `fes/upload-lifecycle-rollback` |
| see A2 | 23, `mac-backup/*` |
| base | 1, `main` |

## Backlog notes that are out of date

- **Item 10** says `fes/invite-signup-copy` was never merged. Its tip 49711b2 is on main.
- **Item 7** names `fes/workspace-sharing` and `fes/workspace-sharing-next`. The second is on main and replaces the first.
- **Items 11, 12, 13, 14, 15 and 55** name `fes/mermaid-sandbox`, `fes/map`, `fes/connectors-wired`, `fes/agents`, `fes/agents-security`, `fes/byok` and `fes/integrations-empty`. All are on main, so start those items from main, not from the branch.

## Not done

- The backlog column covers only branches the backlog names, the upload branches and `mac-backup/*`. A blank cell means not mapped yet, not "none".
- No second reviewer has checked the verdicts. The five superseded rows need it most: the leftover lines were sampled, not read one by one.

## Every branch

Ahead and behind count commits against main. Verdicts:

- **merged**: the tip is an ancestor of main, or every commit has a patch-identical twin there.
- **superseded**: main carries a later version of the same work.
- **live**: main lacks the work and nothing replaced it.

| Branch | Tip | Tip date | Ahead | Behind | Merge-base | Verdict | Evidence | Backlog item |
|---|---|---|---|---|---|---|---|---|
| fes/access-gaps-2 | 5763806 | 2026-12-24 | 0 | 161 | 5763806 | merged | Tip is an ancestor of main, entered by merge 7015b75 |  |
| fes/agents | abb5ace | 2026-12-23 | 0 | 268 | abb5ace | merged | Tip is an ancestor of main, entered by merge 4c49cbc | 14 |
| fes/agents-security | d595673 | 2026-12-23 | 0 | 234 | d595673 | merged | Tip is an ancestor of main, entered by merge d6fa2c3 | 14 |
| fes/beta-followups | 5390e3a | 2026-12-24 | 0 | 214 | 5390e3a | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/brand | 910219f | 2026-12-22 | 0 | 324 | 910219f | merged | Tip is an ancestor of main, entered by merge 4f45d7a |  |
| fes/byok | 02498c4 | 2026-12-22 | 0 | 334 | 02498c4 | merged | Tip is an ancestor of main, entered by merge 324c13a | 15 |
| fes/chat-egress | f12972b | 2026-12-24 | 0 | 31 | f12972b | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/chat-egress-2 | 7629b0f | 2026-12-24 | 0 | 28 | 7629b0f | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/chat-followups | 18f0460 | 2026-12-24 | 0 | 65 | 18f0460 | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/chat-hardening | 90ec6a1 | 2026-12-24 | 0 | 68 | 90ec6a1 | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/chat-inputs | b651a23 | 2026-12-24 | 0 | 30 | b651a23 | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/chat-inputs-2 | 8a37fa8 | 2026-12-24 | 0 | 27 | 8a37fa8 | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/chat-polish | 67372fb | 2026-12-24 | 0 | 26 | 67372fb | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/chat-polish-web | 72f255c | 2026-12-24 | 0 | 16 | 72f255c | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/chat-send-safety | a83a0d6 | 2026-12-24 | 0 | 36 | a83a0d6 | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/cicd | 3e56669 | 2026-12-23 | 0 | 268 | 3e56669 | merged | Tip is an ancestor of main, entered by merge a58c142 |  |
| fes/cloud-integration | e0aac3d | 2026-12-26 | 2 | 0 | 86b7d5b | live | This run's integration branch: main plus the ops docs |  |
| fes/composio | 8086682 | 2026-12-22 | 0 | 334 | 8086682 | merged | Tip is an ancestor of main, entered by merge 95e37e5 |  |
| fes/composio-followups | 8d3591d | 2026-12-24 | 0 | 87 | 8d3591d | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/composio-pinning | dcc44ff | 2026-12-24 | 0 | 90 | dcc44ff | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/composio-session-config | d8844c7 | 2026-12-24 | 0 | 43 | d8844c7 | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/connect-page | 57a764c | 2026-12-23 | 0 | 268 | 57a764c | merged | Tip is an ancestor of main, entered by merge 21a4c55 |  |
| fes/connector-server-cap | 2b21d93 | 2026-12-24 | 0 | 32 | 2b21d93 | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/connectors | 816fc45 | 2026-12-22 | 0 | 335 | 816fc45 | merged | Tip is an ancestor of main, entered by merge 7d7555e |  |
| fes/connectors-wired | aa67838 | 2026-12-23 | 0 | 283 | aa67838 | merged | Tip is an ancestor of main, entered by merge 7d7555e | 13 |
| fes/convex-1-52 | 55a8238 | 2026-12-24 | 0 | 189 | 55a8238 | merged | Tip is an ancestor of main, entered by merge 97bcea0 |  |
| fes/core-next | a9ffa29 | 2026-12-24 | 0 | 140 | a9ffa29 | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/data-tools | 93f141d | 2026-12-22 | 0 | 336 | 93f141d | merged | Tip is an ancestor of main, entered by merge 733b3e5 |  |
| fes/fm-skills | 4016a4d | 2026-12-23 | 0 | 267 | 4016a4d | merged | Tip is an ancestor of main, entered by merge 5374251 |  |
| fes/fm-software | 2516e75 | 2026-12-23 | 0 | 268 | 2516e75 | merged | Tip is an ancestor of main, entered by merge c09c113 |  |
| fes/free-cap | 2576bbd | 2026-12-23 | 0 | 274 | 2576bbd | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/integration | 8f3e6f3 | 2026-12-23 | 0 | 269 | 8f3e6f3 | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/integrations-empty | 37b969a | 2026-12-24 | 0 | 7 | 37b969a | merged | Tip is an ancestor of main, on its first-parent line | 55 |
| fes/invite-signup-copy | 49711b2 | 2026-12-24 | 0 | 8 | 49711b2 | merged | Tip is an ancestor of main, on its first-parent line | 10 |
| fes/launch-prep | 01adcd6 | 2026-12-23 | 0 | 287 | 01adcd6 | merged | Tip is an ancestor of main, entered by merge 17f2d55 |  |
| fes/locked-blank-prompt | 2e2d17c | 2026-12-24 | 0 | 39 | 2e2d17c | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/map | 1bb5b0f | 2026-12-23 | 0 | 287 | 1bb5b0f | merged | Tip is an ancestor of main, entered by merge 7d7555e | 12 |
| fes/mcp-egress-hardening | 2823d15 | 2026-12-24 | 0 | 40 | 2823d15 | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/mcp-hardening | 3d6feff | 2026-12-24 | 0 | 107 | 3d6feff | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/mermaid-cap-drop | 51019df | 2026-12-24 | 0 | 3 | 51019df | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/mermaid-newtab-dark | e9a5103 | 2026-12-24 | 0 | 2 | e9a5103 | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/mermaid-sandbox | bf3a97b | 2026-12-24 | 0 | 9 | bf3a97b | merged | Tip is an ancestor of main, on its first-parent line | 11 |
| fes/more-locators | d21f94e | 2026-12-23 | 0 | 268 | d21f94e | merged | Tip is an ancestor of main, entered by merge 7184389 |  |
| fes/nearby-request-brand | 85545b0 | 2026-12-24 | 0 | 45 | 85545b0 | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/next | ce717fa | 2026-12-23 | 0 | 278 | ce717fa | merged | Tip is an ancestor of main, entered by merge 7d7555e |  |
| fes/oauth-listener-origin | 38c0725 | 2026-12-24 | 0 | 33 | 38c0725 | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/orders-hardening | 44a7f57 | 2026-12-24 | 0 | 34 | 44a7f57 | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/paginate-lists | 39d98f9 | 2026-12-24 | 0 | 180 | 39d98f9 | merged | Tip is an ancestor of main, entered by merge 32638d5 |  |
| fes/plain-chat-approvals | 14168ad | 2026-12-24 | 0 | 91 | 14168ad | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/positioning | 8d407c3 | 2026-12-23 | 0 | 287 | 8d407c3 | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/prompt-request-prefill | 86b7d5b | 2026-12-24 | 0 | 0 | 86b7d5b | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/qa-fixes | 5375537 | 2026-12-23 | 0 | 265 | 5375537 | merged | Tip is an ancestor of main, entered by merge 08462d7 |  |
| fes/release-1 | 21a4c55 | 2026-12-23 | 0 | 260 | 21a4c55 | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/release-2 | 4c49cbc | 2026-12-23 | 0 | 251 | 4c49cbc | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/release-3 | d6fa2c3 | 2026-12-23 | 0 | 225 | d6fa2c3 | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/request-prefill-equipment | 57d0f96 | 2026-12-24 | 0 | 1 | 57d0f96 | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/retry-back | e24df67 | 2026-12-24 | 1 | 90 | dcc44ff | merged | Its one commit e24df67 has the same patch-id as d9b6e7d on main; `git cherry` shows `-` |  |
| fes/retry-cleanup | b5bc94b | 2026-12-24 | 0 | 84 | b5bc94b | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/safety-fixes | 9e14783 | 2026-12-23 | 0 | 241 | 9e14783 | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/team-beta-core | 534c02a | 2026-12-23 | 2 | 225 | d6fa2c3 | superseded | By launch commit 34db0f0, cut from the same merge-base. 57 of its 72 files are identical there; 49 of 2,782 added lines are not. Also contained in fes/team-beta-ui |  |
| fes/team-beta-ui | 54486e0 | 2026-12-23 | 7 | 225 | d6fa2c3 | superseded | By launch commit 34db0f0, cut from the same merge-base. 84 of its 119 files are identical there; 100 of 6,224 added lines are not |  |
| fes/team-remove-busy | a69f762 | 2026-12-24 | 0 | 4 | a69f762 | merged | Tip is an ancestor of main, on its first-parent line |  |
| fes/upload-lifecycle | e5b92b9 | 2026-12-24 | 0 | 53 | e5b92b9 | merged | Tip is an ancestor of main, on its first-parent line | 20 |
| fes/upload-lifecycle-rollback | 4a359d9 | 2026-12-24 | 1 | 53 | e5b92b9 | live, parked | One commit, 4a359d9: sets `REFERENCE_DELETES_IN_THIS_BUILD` to false (true on main). Its message calls it the only approved fallback for fes/upload-lifecycle and says never merge into main | 20 |
| fes/upload-limits | db7205a | 2026-12-24 | 0 | 46 | db7205a | merged | Tip is an ancestor of main, on its first-parent line | 20 |
| fes/upload-ownership | f4679e8 | 2026-12-24 | 13 | 185 | 2a89011 | superseded | By fes/upload-ownership-next: tip f4679e8 is ae91612 on main (same subject and author time), and ddc707d then replaced its claim check with one-use upload tickets | 20 |
| fes/upload-ownership-next | b2cf571 | 2026-12-24 | 0 | 99 | b2cf571 | merged | Tip is an ancestor of main, on its first-parent line | 20 |
| fes/workspace-sharing | fde48a0 | 2026-12-24 | 12 | 185 | 2a89011 | superseded | By fes/workspace-sharing-next: its 12 commits pair one to one with f13e78b..4c6ef58 on main (same subjects and author times, 7 with equal patch-ids). 32 of 2,127 added lines are not on main | 7 |
| fes/workspace-sharing-next | 9720861 | 2026-12-24 | 0 | 120 | 9720861 | merged | Tip is an ancestor of main, on its first-parent line | 7 |
| mac-backup/chat-inputs | 6dae49d | 2026-12-24 | 1 | 32 | 2b21d93 | see A2 | Judged in docs/fes/cloud/mac-backup-reconcile.md | 2 |
| mac-backup/chat-inputs-2 | 16722b2 | 2026-12-24 | 1 | 30 | b651a23 | see A2 | Judged in docs/fes/cloud/mac-backup-reconcile.md | 2 |
| mac-backup/chat-onboarding | 1288c1a | 2026-12-24 | 3 | 214 | 5390e3a | see A2 | Judged in docs/fes/cloud/mac-backup-reconcile.md | 2 |
| mac-backup/composio-pinning-backup | 1e2a28f | 2026-12-24 | 5 | 111 | dfd768e | see A2 | Judged in docs/fes/cloud/mac-backup-reconcile.md | 2 |
| mac-backup/composio-session-config | 4142b5f | 2026-12-24 | 2 | 46 | db7205a | see A2 | Judged in docs/fes/cloud/mac-backup-reconcile.md | 2 |
| mac-backup/connector-server-cap | 7067cf7 | 2026-12-24 | 1 | 36 | a83a0d6 | see A2 | Judged in docs/fes/cloud/mac-backup-reconcile.md | 2 |
| mac-backup/convex-tool-pins | 8c50278 | 2026-12-24 | 1 | 224 | 34db0f0 | see A2 | Judged in docs/fes/cloud/mac-backup-reconcile.md | 2 |
| mac-backup/form-account-scope | bf9b0de | 2026-12-24 | 1 | 205 | bb2ed6c | see A2 | Judged in docs/fes/cloud/mac-backup-reconcile.md | 2 |
| mac-backup/locked-blank-prompt | 94220a7 | 2026-12-24 | 1 | 46 | db7205a | see A2 | Judged in docs/fes/cloud/mac-backup-reconcile.md | 2 |
| mac-backup/member-module-ui | 058fb8b | 2026-12-24 | 1 | 205 | bb2ed6c | see A2 | Judged in docs/fes/cloud/mac-backup-reconcile.md | 2 |
| mac-backup/module-access-editor | bcd7d77 | 2026-12-24 | 1 | 205 | bb2ed6c | see A2 | Judged in docs/fes/cloud/mac-backup-reconcile.md | 2 |
| mac-backup/module-preferences | 3c4ca94 | 2026-12-24 | 2 | 214 | 5390e3a | see A2 | Judged in docs/fes/cloud/mac-backup-reconcile.md | 2 |
| mac-backup/oauth-listener-origin | 6ea8393 | 2026-12-24 | 1 | 36 | a83a0d6 | see A2 | Judged in docs/fes/cloud/mac-backup-reconcile.md | 2 |
| mac-backup/order-uncertain | 6c37097 | 2026-12-24 | 1 | 190 | 79e0594 | see A2 | Judged in docs/fes/cloud/mac-backup-reconcile.md | 2 |
| mac-backup/orders-recovery-list | 1294c2d | 2026-12-24 | 1 | 214 | 5390e3a | see A2 | Judged in docs/fes/cloud/mac-backup-reconcile.md | 2 |
| mac-backup/service-form | ac44194 | 2026-12-24 | 1 | 119 | 7f30c44 | see A2 | Judged in docs/fes/cloud/mac-backup-reconcile.md | 2 |
| mac-backup/service-guard | 578433c | 2026-12-24 | 1 | 119 | 7f30c44 | see A2 | Judged in docs/fes/cloud/mac-backup-reconcile.md | 2 |
| mac-backup/service-log-pages | bd76e19 | 2026-12-24 | 1 | 190 | 79e0594 | see A2 | Judged in docs/fes/cloud/mac-backup-reconcile.md | 2 |
| mac-backup/service-request-retry | 3caa607 | 2026-12-24 | 1 | 205 | bb2ed6c | see A2 | Judged in docs/fes/cloud/mac-backup-reconcile.md | 2 |
| mac-backup/skill-install-recheck | 82b274e | 2026-12-24 | 4 | 205 | bb2ed6c | see A2 | Judged in docs/fes/cloud/mac-backup-reconcile.md | 2 |
| mac-backup/slow-reply-check | acfca42 | 2026-12-24 | 2 | 218 | 668a946 | see A2 | Judged in docs/fes/cloud/mac-backup-reconcile.md | 2 |
| mac-backup/turn-denial-wins | 0460318 | 2026-12-24 | 1 | 220 | 7e0bb63 | see A2 | Judged in docs/fes/cloud/mac-backup-reconcile.md | 2 |
| mac-backup/workspace-module-access | e11d986 | 2026-12-24 | 1 | 205 | bb2ed6c | see A2 | Judged in docs/fes/cloud/mac-backup-reconcile.md | 2 |
| main | 86b7d5b | 2026-12-24 | 0 | 0 | 86b7d5b | base | The branch everything is compared against |  |
| wip/upload-limits-wip-backup | 4fba16d | 2026-12-24 | 1 | 61 | e80e2f8 | superseded | By 6715f79, which chose the opposite design: a replaced logo or banner always keeps its bytes. The branch's `releaseBrandingFile` is nowhere on main | 20 |

## Rerun it

Capy machines start with a shallow clone, which gives wrong ahead and behind counts. Fetch the full history first.

```sh
git fetch --unshallow origin; git fetch --prune origin
bun scripts/fes/branch-census.ts                                          # facts as TSV
bun scripts/fes/branch-census.ts --check docs/fes/cloud/branch-census.md  # what moved since this snapshot
```
