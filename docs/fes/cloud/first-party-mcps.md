# Connecting our own MCP servers to FES AI

Checked on December 27, 2026, from public pages only. Nobody signed in, registered an app or read private code.

## Result

- **FES Directory** is already built into chat. There is nothing to connect.
- **The Roopairs agent gateway** is public at `https://mcp.roopairs.com/mcp`, and what it publishes fits our Connect button without new sign-in code. One check is missing: nobody has tried whether it accepts our callback address.
- **The Field Service MCP** has no public address that I could find, so nobody can connect it yet. [What it needs](#field-service-mcp-what-it-needs-first) is listed below.
- **After connecting, chat asks for approval on every call, including reads.** That is safe but slow. Changing it needs [a decision](decisions/roopairs-reads-without-asking.md).

## What each server publishes

| | FES Directory | Roopairs gateway | Field Service MCP |
|---|---|---|---|
| Address | `https://fes.directory/mcp/fes` | `https://mcp.roopairs.com/mcp` | None found |
| Sign-in | None | Roopairs account, through OAuth | Unknown |
| How an app registers | Not needed | Automatically, or with a hosted client document | Unknown |
| Tools | 8, all read only | Hidden until you sign in | Unknown |
| MCP versions | 2025-06-18 and 2026-07-28 | Hidden until you sign in | Unknown |

- For the Field Service MCP I looked in the official MCP Registry, web search results and fes.directory's public pages. `ops/BACKLOG.md` calls it a private build.
- Makini has a page called "Roopairs MCP server". That is Makini's own product, not our gateway.
- fes.directory's `llms.txt` only mentions its other server, at `/mcp`, with 3 general tools. AI apps that read that file won't find the 8-tool server. The fix belongs in the directory's repo.

## Roopairs: from the button to the first answer

| Step | What happens | State |
|---|---|---|
| 1. Connect | FES AI reads the gateway's two public sign-in documents | Works. `packages/backend/tests/first-party-connect` runs our code on recorded copies |
| 2. Register | FES AI registers itself and sends its callback address | **Not tried.** It creates a record on the gateway |
| 3. Sign in | The person signs in to Roopairs and approves FES AI | Not tried. It needs a Roopairs account |
| 4. Return | FES AI swaps the code for tokens and stores them encrypted | Built and tested with stand-ins. Our docs record no real sign-in with any server yet |
| 5. Ask | Chat lists the tools and asks before each call | Built, with the two limits below |

### Order of work

1. **Try the registration once.** Someone allowed to create a record on the gateway runs [this command](#the-registration-check). MaintainX and FMX had the same check on December 23.
2. **Add one row to `apps/v2/lib/facility-software.ts`.** It needs no new screen. I tried this row locally, and the type check and the existing tests for that list pass:

   ```ts
   {
     id: "roopairs",
     name: "Roopairs",
     description: "Jobs, estimates, invoices and equipment records.",
     icon: "tool",
     kind: "oauth",
     url: "https://mcp.roopairs.com/mcp",
     note: "For Service Companies that run on Roopairs.",
   },
   ```

   Confirm the description after the first sign-in, when the real tool list is visible.
3. **Connect a test account and ask one question.** That covers steps 3 to 5 in the table.
4. **Move to a hosted client document.** Today every click on Connect or Reconnect registers FES AI again. With a hosted document there is one FES AI for everyone and nothing to register. The current MCP spec prefers this and [deprecates automatic registration](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration). Serve the document from the same host as the callback, because a sign-in server [may refuse a callback on another host](https://www.ietf.org/archive/id/draft-ietf-oauth-client-id-metadata-document-00.html#section-6.1).

### Two limits in chat

- **Approvals.** Each call to a connected server needs its own yes, for that exact call. A question that takes three lookups needs three approvals. Incognito chats and read-only agents can't call connected servers at all.
- **Long tool lists.** Chat shows the model at most 40 tools and 16,000 characters, and nothing says which tools were left out. In a test with 40 tools the size of FES Directory's, it saw 25.

## Field Service MCP: what it needs first

It fronts many vendor systems, so its own sign-in is only half of the work. For a one-click Connect in FES AI as it works today, it needs:

- **A public https address** for the MCP server.
- **Two public documents:** `/.well-known/oauth-protected-resource` for the server, and `/.well-known/oauth-authorization-server` for its sign-in.
- **Automatic registration that accepts our callback,** `https://aromatic-swordfish-453.convex.site/mcp/oauth/callback`, for an app without a secret. Support for a hosted client document as well avoids changing this later.
- **PKCE with S256.**
- **Vendor accounts linked on its own pages.** FES AI can't open a link or ask for a password in the middle of a tool call.
- **One shared set of tools, not a set per vendor.** 19 separate sets would not fit in the limits above.
- **Reads and changes in separate tools.** A tool that can do both can never skip the approval card.
- **Answers within 8 seconds and 16,000 characters.** FES AI stops waiting after 8 seconds, connection setup included, and cuts longer answers.

The shared work-order shape itself is item 68 in `ops/BACKLOG.md`.

## Check it again

These only read public information. The last one should answer 401 and name the first address.

```bash
curl -s https://mcp.roopairs.com/.well-known/oauth-protected-resource/mcp
curl -s https://mcp.roopairs.com/.well-known/oauth-authorization-server
curl -si https://mcp.roopairs.com/mcp -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"check","version":"1"}}}'
```

### The registration check

This one writes: it creates one app record on the gateway, the same as a click on Connect. An answer of 201 means our callback is accepted. `invalid_redirect_uri` means the gateway's owner has to allow it first.

```bash
curl -si https://mcp.roopairs.com/oauth/register -H 'content-type: application/json' \
  -d '{"client_name":"FES AI","redirect_uris":["https://aromatic-swordfish-453.convex.site/mcp/oauth/callback"],"grant_types":["authorization_code","refresh_token"],"response_types":["code"],"token_endpoint_auth_method":"none","scope":"offline_access"}'
```

## Later, when billing is on

Connecting a server counts as a paid feature once billing is switched on. Whether Roopairs customers should pay to connect Roopairs is a pricing question for then. This plan leaves the rule as it is.
