# Connector reliability

Every request the backend sends to someone else's server: how long it may take, whether it is tried again, and what happens when it fails. Read from the code on December 27, 2026. Paths are under `packages/backend/convex` unless they say otherwise.

## Where it stands

**Already bounded:** FES Directory, the manufacturer locators, weather, integrations (signing in, listing and calling tools), chat replies, dictation, pictures, locked chats, chat titles, shortening a long chat, email and store search.

**Still open, most useful first:**

1. **The chat tools that are off until a key is set:** web search, the page reader and memory. A tool that hangs holds the whole reply. The chat's own two-minute limit doesn't end it: the AI SDK (7.0.22) only acts on that limit when the next piece of the reply arrives, and none does while a tool hangs. Before weather had a time limit, a silent weather server kept a reply in the browser waiting for more than 135 seconds.
2. **What chat hears about an app from Composio that needs reconnecting.** A reply isn't given such an app at all, so chat can't say so. For an integration with its own sign-in server, it can.
3. **Composio in the admin console.** Its requests have no time limit yet. The requests for connecting an app stop after 20 seconds.
4. **Analytics,** which is off until a key is set too.

## Rules for a new call

1. **Give it a time limit with `callOutbound`** (`outbound/call.ts`). The limit covers every round trip, reading every body, and the second try. When the call is over, it ends the request too, so nothing more is downloaded. If a chat reply is waiting for the call, pass the reply's `signal` too, so Stop ends it. Without the signal, Stop only changes the screen: the reply's job keeps running until the call ends. Convex runs a fixed number of scheduled jobs at once ([8 on its Free and Starter plans, 256 on Professional](https://docs.convex.dev/production/state/limits)). When all of those places are taken, everyone's replies wait.
2. **Read the body inside the call.** A server can send its headers and then go quiet.
3. **Read it with `readJsonCapped` or `readTextCapped`** (`inference/urlSafety.ts`). They give up after 4 MiB, or after the size you name when a good answer can be bigger. A job has 64 MB of memory, and an answer that fills it ends the job on the spot, the whole chat reply included. `outbound/answers.test.ts` fails when our code reads one any other way.
4. **Ask for a second try only when sending the request twice is harmless.** Reads qualify. A tool call on a custom integration, a sign-in code, an order and a charge do not.
5. **Try again after** a dropped connection, a cut-off answer, a 408 or a 5xx. **Not after** any other 4xx, or an answer that was too long.
6. **Treat 429 as "wait", not "try again".** Go back only after the time the server asks for in `Retry-After`. If that doesn't fit in the limit, say it is busy.
7. **Retry in one place.** Two layers that each try twice send four requests to a server that is already struggling.
8. **Tell the person what failed and what to do next.** The vendor's own error text goes to the server log, with links and keys masked.

## Every call

"Model retries" means the AI SDK's default: up to two more tries before an answer starts, with growing waits that follow the provider's retry headers.

Our own code reads an answer up to 4 MiB, unless the row names another size. A longer one fails the call. Two calls don't need the text of the answer: an email the service accepted still counts as sent, and a key it accepted still counts as valid. Libraries read their answers themselves, so this limit doesn't cover them: the AI SDK for model replies, and Autumn's for charges and plan checks.

### Always on

FES Directory needs `FES_DIRECTORY_MCP_URL`, and anything that runs a model needs an OpenRouter key.

| Call | Time limit | Tried again | Rate limit and cache | When it fails |
|---|---|---|---|---|
| FES Directory lookups in chat and the company panel (`fes/client.ts`) | 10 s for the whole lookup, with another 30 s limit around it in chat. Stop ends it sooner | Once, after a dropped or cut-off answer, a 408 or a 5xx | A 429 is not repeated. A repeat within one reply reuses the first answer | A plain sentence: couldn't reach it, took too long, had a problem, or busy |
| City against ZIP check (`fes/placeCheck.ts`) | 3 s | No | None | The check is skipped and the lookup goes ahead |
| Manufacturer locators (`fes/locator.ts`, `packages/connectors`) | 15 s a request, 40 s a lookup | No | One request per host every 2 s, each site's robots.txt (kept for 24 h) and `Retry-After`, all three across every chat. 24 h cache | That source reads "could not be reached". The others still show |
| Weather (`inference/openMeteo.ts`) | 8 s to find the place, then 8 s for the forecast | Once, after a dropped or cut-off answer, a 408 or a 5xx | A 429 is not repeated. No cache | The model is told the weather service isn't working, and not to guess. No card shows |
| Chat replies (`inference/stream.ts`) | Ends after 120 s of silence from the model. A tool that hangs is not covered | Model retries | Follows the provider's retry headers | "The model stopped responding, so I ended this reply instead of leaving you waiting." |
| Repair of an empty reply (`inference/replyRepair.ts`) | 60 s for each repair, retries included | Model retries | None | The reply ends with the provider's error |
| Locked chats (`lockedInference.ts`) | 5 min for the reply. The browser gives up after 90 s without a word | Model retries | None | The text so far stays and says "Stopped". With no text, after 90 s of silence: "The model stopped responding. Try again." At the 5 minute limit: "This reply took too much time. FES AI stopped it." When the model breaks off: "FES AI couldn't finish this reply. Try again." |
| A picture asked for in a chat reply (`imageWorker.ts`) | 5 min | No | Answers over 30 MiB are not read. That's a picture of about 22 MiB | "Couldn't make that image". If the job dies, the card says so about a minute later |
| A picture from the Image model (`inference/image.ts`) | 5 min | No | Answers over 30 MiB are not read, as above | The provider's error, or "This image took too long, so I stopped waiting for it. Try again." It isn't charged |
| Pictures fetched by link: an old attachment, or a made picture that comes back as a link (`inference/image.ts`) | 30 s for an attachment. A made picture shares the limit of the request that made it | No | Attachments over 8 MiB and made pictures over 16 MiB are not read | "Couldn't be downloaded" for an attachment. A made picture is left out |
| Chat titles (`inference/titles.ts`) | 30 s, retries included | Model retries | None | The first few words of the question, or "New thread" |
| Store categories (`storeCategorize.ts`) | None | Model retries | None | The next run, six hours later |
| Shortening a long chat (`compaction.ts`) | 4 min, retries included | Model retries | None | The chat keeps its full history. The person can't send while it runs. If the job dies, the chat opens again after 5 minutes |
| Dictation (`transcription.ts`) | 90 s | No | None | A sentence by status code, or "Voice input took too long to answer. Try again?" The clip is deleted either way, so it has to be spoken again |
| Check of a person's own model key (`modelKeys/openrouter.ts`) | 8 s | No | 12 a minute per person for saving a key and "Check again" | "Couldn't reach OpenRouter to check your key. Try again in a moment." A new key is saved unchecked, unless it would replace a working one |
| Model lookup in the admin console (`models.ts`) | None | No | None | An error in the console |
| List of models that keep no data (`zeroRetention.ts`) | None | On the next run, six hours later | Keeps the last good list | Nothing changes for the person |
| Store search (`procurement/catalog.ts`) | 15 s | No | 12 searches a minute per person | "Store search is unavailable. Try again or paste a product link in Orders." |

### On when a person connects something

| Call | Time limit | Tried again | Rate limit and cache | When it fails |
|---|---|---|---|---|
| Listing an integration's tools (`inference/mcp.ts`) | 8 s for the handshake and up to five pages | No | Answers over 4 MiB are not read | The other integrations still load |
| Calling an integration's tool (`inference/mcp.ts`) | 8 s with the handshake | Never. It may already have acted | Answers over 4 MiB are not read | Says whether the call failed, or was sent and can't be confirmed |
| Finding and registering with a sign-in server (`inference/mcpOAuth.ts`) | 8 s each | No | Answers over 1 MiB are not read | The connect window closes, and a sentence says why |
| Sign-in token, first and renewed (`inference/mcpOAuth.ts`) | 15 s | Never. A code works once, and a renewal may already have replaced the token | Answers over 1 MiB are not read | The integration sits this reply out, and chat is told that its sign-in couldn't be renewed just now, or has expired. The next use tries again. Someone connecting reads "Try connecting again. The server didn't finish this sign-in." |
| Composio connections (`connectors/composioApi.ts`) | 20 s | Setup after 10 s, 1 min and 5 min. Cleanup after 30 s, 2 min and 10 min | A 429 counts as worth trying again in both | "Couldn't reach Composio. Try again in a moment." |
| Daily refresh of the app list (`connectors/sync.ts`) | 20 s a request | The next day, or when someone opens Integrations and the list is over a day old | None | The last good list stays |
| Composio extensions in the admin console (`composio.ts`) | **None** | No | None | An error in the console. A failed add is undone |

### Off until a key is set

| Call | Key | Time limit | Tried again | When it fails |
|---|---|---|---|---|
| Web search and page reader (`inference/search.ts`, `inference/webFetch.ts`) | `EXA_API_KEY` | None | No | The model gets the vendor's raw error text. Answers over 16 MiB are not read, and the model is told so |
| Memory (`supermemory.ts`) | `SUPERMEMORY_API_KEY` | 5 s when a reply looks something up. None elsewhere | No | The reply goes on without it |
| Billing (`usageLedger.ts`, `inference/billing.ts`, `slots/billing.ts`) | `AUTUMN_SECRET_KEY` | 20 s for a charge, 25 s for a prize pass. None for plan checks | A charge up to 8 times, with one idempotency key. A prize pass never | The charge stays on the books until it lands |
| Email (`email.ts`) | `RESEND_API_KEY` | 15 s | Never. No answer can mean it was sent | The caller gets a sentence saying why, and whether it may have been sent all the same |
| Adding a new account to the mailing list (`clerk.ts`) | `RESEND_API_KEY`, `RESEND_AUDIENCE_ID` | 15 s | After 1 min, 10 min and 1 h, for no answer, a 408, a 429 or a 5xx | A line in the server log. The sign-up doesn't wait for it |
| Analytics and tracing (`posthog.ts`, `axiom.ts`, `braintrust.ts`) | `POSTHOG_PROJECT_TOKEN`, `AXIOM_TOKEN`, `BRAINTRUST_API_KEY` | None on the request. 4 s around some of them | No | Errors are dropped. A silent server can still hold up the step that waits for it |
| What free chats cost today (`posthog.ts`) | `POSTHOG_PERSONAL_API_KEY`, `POSTHOG_FREE_COST_ENDPOINT` | None | On the next run, ten minutes later | The last amount it read stays in use |

### Not reachable in production

- **Zinc test orders** (`procurement/zincSandbox.ts`): 15 s a try, three tries with one idempotency key. Nothing in the app calls it yet.
- **Demo sign-in** (`apps/v2/app/try/route.ts`): no time limit. It never runs on the production deployment.

## How Convex differs from a browser

Both were confirmed on December 27, 2026 by running them on a local Convex backend (build `precompiled-2026-12-21-26984c6`), and match that build's source. Tests in Bun don't show either one.

- **Abort a controller once.** A second `abort()` does nothing in a browser. In Convex it throws "The stream is not in a state that permits close" outside any `try` block, even when the request is long over, and the whole action ends there. `callOutbound` aborts in one place only.
- **A request started with a signal that is already aborted still goes out.** Check `signal.aborted` before sending, as `callOutbound` and `mcpFetch` in `inference/mcp.ts` do.

## Vendor limits worth knowing

Read from each vendor's own pages on December 27, 2026.

- **Open-Meteo** answers weather and the city against ZIP check. Its free service is for non-commercial use only, with fewer than 10,000 calls a day, 5,000 an hour and 600 a minute ([terms](https://open-meteo.com/en/terms)). FES AI has a commercial plan: with `OPEN_METEO_API_KEY` set, both go to the plan's own servers.
- **OpenRouter** gives the provider behind a dictation 60 seconds ([speech to text](https://openrouter.ai/docs/guides/overview/multimodal/stt)). Our limit is longer, so its own answer still gets through. For pictures it states no limit. Its example of a high quality one took 94 seconds ([image generation](https://openrouter.ai/docs/guides/overview/multimodal/image-generation)).
- **Composio** counts requests for the whole organization over a fixed one-minute window that all its signed-in endpoints share. A tool call can also run into the connected app's own quota ([rate limits](https://docs.composio.dev/reference/rate-limits)).
- **MCP** says clients should set a time limit on every request, and tell the server when they give up on one ([lifecycle](https://modelcontextprotocol.io/specification/2025-06-18/basic/lifecycle)).
- **Convex** never repeats an action by itself, because it can't know whether the action already did something outside ([actions](https://docs.convex.dev/functions/actions)).
