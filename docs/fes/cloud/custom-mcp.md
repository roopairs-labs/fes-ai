# Custom MCP servers

How the add-your-own list works: what a person can add, what is refused, and where the code is. Written December 27, 2026 (UTC). Owner: custom-mcp (FESA-58). Setup and the operator's check are in section 6 of [connectors-config.md](../connectors-config.md).

**Short answer.** Anyone with a seat can add the address of a remote MCP server, with headers or an OAuth sign-in. Its tools then join their chats. A server belongs to the person who added it, and up to 25 fit per person, counting store installs and connectors.

## What is refused, and why

Add, Edit and Test share these checks. The form shows the reason, and nothing is saved or sent.

| Typed | Why it's refused |
|---|---|
| A URL that isn't `https://`, or is for a host inside a network | The server is called from our backend, with the person's credentials |
| A username and password in the URL | The URL is saved as typed. Header values are encrypted |
| A header name with a space, a colon or an accent, or a value with a line break or a character like "…" | A request can't carry it. A "…" usually means a masked key was copied |
| `Host` and `Content-Length` | The request sets both itself |
| The same header twice, a value without a name, or a new header without a value | It isn't clear what to send |

A URL that stays the same is not checked again, so a stricter check never blocks a rename.

## Saved header values and sign-ins

- Values are encrypted when they are saved and never sent back to the browser. The form only knows that one exists.
- Signing in again leaves the old sign-in in use until the new one is finished. Closing the window or saying no on the service's page changes nothing.
- Leaving a saved value blank keeps it. Renaming its header asks for the value again.
- Connect asks for the permissions the MCP server says it needs (`scopes_supported` in the server's own document). It adds `offline_access` where the sign-in server offers that, so the sign-in can be renewed. When the server doesn't say what it needs, Connect asks for everything the sign-in server lists.
- A saved value or sign-in only goes to the exact address it was saved for. At a new address, Test and Save ask for the value again, and an OAuth server has to be connected again.
- A renewed sign-in keeps the permissions the person allowed on the service's page. That can be more or less than Connect asked for, so the renewal doesn't name any.

## When a server can't be used

- Test connection says why in one sentence. A server without any tools counts as connected, with a note that chats can't use it yet.
- The row keeps how the last test, chat or Connect went. A test of something that isn't saved yet doesn't change it. The saved key typed again counts as saved.
- A chat that started before an edit doesn't change it either. It used the old address or key.
- A tool that refuses one call leaves the row alone, because the connection works. The chat shows that one.
- A tool can need a permission the sign-in doesn't have, and the server then names it (`insufficient_scope`). The row says that one tool needs another permission, and the other tools go on working. Signing in again asks for it, together with everything that was allowed before. If the service turns that list down, FES AI goes back to what the server says it needs. Disconnecting or saving another address also starts from there.
- A key that lacks a permission for one tool leaves the row alone too. The chat says what is missing.
- Saving another address or key clears the old result, and the row says "Not tested yet".
- The sentences are in `describeMcpFailure` (`inference/mcpDiagnostics.ts`). The ones for Connect are in `inference/mcpOAuth.ts`.

## What a server has to support

- Streamable HTTP: one address that takes a POST and answers with JSON or an event stream. The older transport, with a separate `/sse` address, is not supported.
- Speed: listing tools or calling one, connecting included, has to finish within 8 seconds. Connect looks for the server's sign-in for at most 8 seconds, and then has 8 more to register FES AI there.
- Size: one answer can be up to 4 MiB.
- Redirects are followed within the same site while connecting and listing, and never for a tool call.

## Where it is

| Part | File |
|---|---|
| Add, edit, remove, test | `packages/backend/convex/mcpServers.ts` |
| Sign-in | `packages/backend/convex/mcpOAuthFlow.ts`, `packages/backend/convex/inference/mcpOAuth.ts` |
| Calls to a server | `packages/backend/convex/inference/mcp.ts` |
| Which addresses may be called | `packages/backend/convex/inference/urlSafety.ts` |
| The list and the form | `servers-card.tsx` and `mcp-server-form.tsx` in `apps/v2/components/settings/integrations/` |

Tests: `customServerInput`, `savedCredentialAddress`, `testConnectionAccess`, `connectionReasons`, `missingPermission` and `mcpServerCap` in `packages/backend/convex/membership/`, and `mcp-server-form.test.tsx` and `connection-result.test.tsx` next to the form.
