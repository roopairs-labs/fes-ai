# FES AI web app

The Next.js app behind FES AI, built from the open-source Whirl app. It talks to the
Convex backend in [`packages/backend`](../../packages/backend) for nearly
everything, and signs people in with Clerk.

## Running it

Set up the backend and environment first; the
[self-hosting guide](../../docs/self-hosting.md) walks through it. Then:

```sh
cp .env.example .env.local   # fill in Convex + Clerk
bun run dev                  # http://localhost:3000
```

`bun run dev` also rebuilds the artifact runtime (`public/artifact-runtime.js`),
the bundle sandboxed React artifacts run on.

## Layout

| Path            | What's there                                                   |
| --------------- | -------------------------------------------------------------- |
| `app/`          | Routes. `(shell)` is the chat app; `about`, `pricing`, and `share` are public pages |
| `components/`   | UI, grouped by feature (`thread/`, `settings/`, `integrations/`, ...) |
| `components/ui` | Shared primitives: dialogs, buttons, menus                     |
| `lib/`          | Hooks, caches, and helpers; `lib/site.ts` holds the instance's name and links |
| `public/`       | Static assets, fonts, and the service worker                   |
| `scripts/`      | Build helpers and screenshot tooling                           |

`/debug` is a workbench for the thread view: every message state, a fake
streaming reply, and previews of one-off modals, all without a backend. It is
for development: a production build answers with the not-found page.

## Checks

```sh
bunx tsc --noEmit
bun run lint
bunx playwright install chromium webkit   # once
bun run test:e2e
```

`bun run test:e2e` builds the app and opens it in Chromium and WebKit. It needs
no keys: it starts its own local backend, with stand-ins for Clerk, the model and
FES Directory. Tests live in `e2e/` and end in `.e2e.ts`.

CI's WebKit is newer than most people's Safari, so it can miss bugs they still
have. To run the tests in WebKit 26.5, about 15 minutes on one machine:

```sh
bun add --dev --no-save @playwright/test@1.61.1
bunx playwright install webkit
bun run test:e2e --project=webkit
```

Do that after a change to scrolling, frames or diagrams. `bun install` brings the
usual version back.

See [CONTRIBUTING.md](../../CONTRIBUTING.md) for conventions.
