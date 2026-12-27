# Long-session hygiene and performance audit (partial)

Status on Dec 27, 2026: stopped early by a model usage limit. This is one reader's first pass at commit `e0aac3d`. Nothing is fixed yet, and no finding has been reproduced in a browser. Nine area audits were started and none of them finished, so they contribute nothing here.

- **Done:** CI baseline, first-load size of three pages, a list of every listener, timer, observer and module-level cache in `apps/v2`, and a read of the files named below.
- **Not done:** which packages fill the first-load JavaScript, any browser measurement of memory or CPU, and every area under "Not covered".
- **Next step:** match the first-load chunks to packages with source maps, then finish the area reads.

Each finding says how it is known. **Measured** means a build or script produced the number. **Read** means the code was traced and nothing was run.

## Findings, ranked by user impact

### 1. The first page load ships 1.2 MB of gzipped JavaScript

Measured from one production build (`bun run build` in `apps/v2`, Next 16.3.0, placeholder Convex and Clerk values). Each size is the sum of the script files that the built HTML loads, leaving out `noModule` scripts. KB is 1,024 bytes.

| Page | Scripts | JavaScript | Gzipped | CSS gzipped |
|---|---|---|---|---|
| `/` | 37 | 4,202 KB | 1,237 KB | 44 KB |
| `/about` | 28 | 2,138 KB | 634 KB | 40 KB |
| `/pricing` | 23 | 1,866 KB | 548 KB | 40 KB |

The six largest scripts on `/` are 173, 143, 121, 76, 72 and 67 KB gzipped.

- **Not known yet:** which packages are in those scripts. `next experimental-analyze --output` runs, but its chunk names do not match the names in a normal build. A build with `productionBrowserSourceMaps: true` also succeeds, and its maps can answer this.
- **Candidates to check first**, from import statements only: `streamdown`, `@streamdown/code` and `@streamdown/math` in `components/thread/markdown.tsx`, `katex` in `components/math/katex-formula.tsx`, `html-docx-js-typescript` in `lib/document-export.ts`, and `posthog-js` in `lib/posthog.ts`.
- **Already loaded on demand:** the map, chart plot, document editors, Sucrase, and the Settings, Integrations, Agents, Team, Requests and Orders views.
- **Proposed fix:** decide after the package breakdown. Load later whatever the first screen does not need.

### 2. Locked chats cost synchronous storage work on every listing update

Read. `components/app-shell.tsx:252-262` runs whenever the thread listing or the active thread changes. It calls `clearThreadMessageCache` for every locked thread. Each call (`lib/message-cache.ts:104`) does one `removeItem`, one `getItem` with a JSON parse, and one `setItem`, even when nothing is cached for that thread. With 50 locked threads, one listing update does 150 synchronous `localStorage` operations.

- **Reproduce:** count `Storage.prototype` calls while a listing with 50 locked threads updates.
- **Proposed fix:** return early when the index does not hold the thread, or clear only threads that have just become locked.
- **Test:** call it for threads that are not cached and expect no writes.

### 3. Transcript cache writes run on the main thread

Read. `lib/messages.ts:477` calls `writeThreadMessageCache` in an effect each time a settled transcript changes. It serializes up to 60 messages, and up to 300,000 characters, before one synchronous `setItem`. `lib/idle-storage.ts` exists to defer this kind of write, but this path does not use it.

- **Reproduce:** profile the end of a reply in a long thread.
- **Proposed fix:** measure first. If it shows up, move the write to idle time, and keep the rule that a locked thread's transcript is never written.

### 4. Small module-level sets that only grow

Read. Each entry is a short string, so the cost is small. They still break the rule in `CLAUDE.md` that every module-level Map or Set needs an eviction path.

| Where | One entry per |
|---|---|
| `lib/image-cache.ts:9` `loaded` | distinct image URL shown |
| `lib/artifact-panel.ts:42` `autoOpened` | document, page or map view opened |
| `lib/posthog.ts:93` `capturedOnce` | distinct once-only event key |
| `lib/use-optional-query.ts:49` `reported` | not checked |

`components/whirl-rings.tsx:36` `parkedPoses` never deletes entries either, but no component passes `continuityId`, so it stays empty. It can be removed.

## Checked by reading, no problem found

- `lib/assistant-stream.ts`: `components/thread/assistant-message.tsx:195` clears the entry when the reply settles or the message unmounts.
- `lib/use-typewriter.ts`: the interval is cleared, and it stops in a background tab.
- `lib/thread-warm.ts`, `lib/idle-storage.ts` and `lib/fes-locations.ts`: capped at 400, 32 and 200 entries.
- `lib/latest-visual.ts`, `lib/page-visibility.ts`, `lib/cached-list.ts` and `lib/use-send-glide.ts`: each has a teardown.
- `components/thread/thread-view.tsx` and `components/chat-view.tsx`: listeners, timers and the resize observer are torn down.
- `components/team/member-access-saves.ts` and `components/orders/request-session.ts`: entries leave when the save or send settles.

## Not covered

- Voice input, attachments, model picker and search.
- Map, charts, editor, diagrams and sandboxed frames.
- Locked chat memory: keys, decrypted text and timers.
- Settings, Integrations, Agents, Team, Orders and Requests. `components/app-shell.tsx` keeps the last one opened mounted behind the chat.
- What Convex sends to an open tab during a reply.
- Animations that run while idle or out of sight.
- The service worker cache.

## CI baseline

Every typecheck and test step in `.github/workflows/ci.yml` passed on this commit before any change, on Bun 1.4.4. CI pins Bun 1.4.5.
