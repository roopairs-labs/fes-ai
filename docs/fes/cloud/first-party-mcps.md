# Connecting facility apps and our own servers

Checked on December 27, 2026, from public pages only. Nobody signed in, registered an app or read private code.

## Result

- **Three of the seven apps run an official server:** FMX, Limble and Ecotrak. We connect to those and build nothing.
- **Four have none that I could find:** ServiceChannel, Corrigo, UpKeep and Toast. Those need a server of our own.
- **Start with [ServiceChannel, read only](#first-app-servicechannel-read-only).**
- **Build it on the Field Service MCP, not on a new server.** That private build has 19 connectors, but I found no public address for it, so nobody can connect to it yet.
- **The Roopairs gateway covers none of the seven.** It is worth connecting for its own records. [What is left](#roopairs-gateway).

## The seven apps

| App | Where the connection comes from | What is missing before a person can use it |
|---|---|---|
| FMX | FMX's own server, in early access | A full test by someone whose FMX account has it switched on. FMX accepted our registration and showed its sign-in page on December 23 |
| Limble | [Limble's own server](https://help.limblecmms.com/en/articles/12902567-limble-mcp-user-setup-guide), with keys the customer creates | A full test by someone with a Limble account |
| Ecotrak | [Ecotrak's own server](https://www.ecotrak.com/legal/mcp) | Ecotrak refused our callback address on December 23. It has to allow the address, or accept a [hosted client document](#after-connecting), which its server says it supports |
| ServiceChannel | Our own server | The server, and an app that the customer [registers inside ServiceChannel](https://developer.servicechannel.com/basics/general/app-registration/) |
| Corrigo | Our own server | The server, and [keys from the customer's Corrigo administrator](https://developer.corrigo.com/reference/authorization). Service Companies use a separate API, [CorrigoPro Direct](https://developer.corrigopro.com/docs/configuration), which some memberships don't include |
| UpKeep | Our own server | The server, and a [token from the customer's UpKeep administrator](https://developers.onupkeep.com/#authentication). Only Enterprise accounts have the API |
| Toast | Our own server, last | The server, and [keys that an employee of the restaurant creates](https://doc.toasttab.com/doc/devguide/devApiAccessRequirements.html). They [only read](https://doc.toasttab.com/doc/devguide/devApiAccessUserGuide.html), and they cover orders, menus and staff, not repairs |

The UpKeep and Toast servers in the official MCP Registry belong to other companies. ServiceChannel and Corrigo have no entry there.

## What our two servers could cover

- **Field Service MCP: ServiceChannel, Corrigo and UpKeep.** All three hold work orders, locations and equipment, so they fit the shared work-order shape in item 68 of `ops/BACKLOG.md`. Toast doesn't fit. No public page lists the 19 connectors, so the first question for its owner is which of these three it already has.
- **Roopairs gateway: only what is already in Roopairs.** Roopairs says [jobs from ServiceChannel, Corrigo and Ecotrak arrive there as work](https://www.roopairs.com/blog-posts/roopairs-vs-maintainx), so a Service Company may see those jobs through it. The gateway hides its tools until someone signs in, so this is unconfirmed.

## First app: ServiceChannel, read only

**Why this one**

- One API serves both restaurant brands and the Service Companies they send.
- It is the only one of the four with a [public test environment](https://developer.servicechannel.com/basics/introduction/sandbox-mode/), so most of the work can be checked before a customer is involved.
- It adds something new. FMX, Limble and MaintainX already cover the apps a restaurant uses for its own maintenance.

**The catch.** Service Companies have to buy API access from ServiceChannel: [from $500 a month, plus $1,000 for setup, on a three-year contract](https://servicechannel.com/tools/integrate-your-systems-with-servicechannel/). The first customer should be one that already has it. The [API terms](https://servicechannel.com/wsi-terms-of-service/) limit who may use it and for what, so someone with authority should read them first.

**What is missing, in order**

1. An answer on whether the Field Service MCP already has ServiceChannel.
2. Four tools that only read: find a location, list work orders, open one, read its notes. Test them on made-up data, then in the public test environment.
3. A public address and a sign-in for the server, as listed below.
4. A setup page on that server. The customer's administrator pastes the ID and secret of their ServiceChannel app once. Then each person signs in to ServiceChannel with their own account, so they only see what ServiceChannel lets them see.
5. A full test with the first customer. Only then does ServiceChannel get a Connect button.

**One change from [our December 23 plan](../servicechannel-connector.md).** There, FES AI keeps each person's ServiceChannel sign-in and the server keeps nothing. That is less work, but only FES AI could use the server. For Claude and ChatGPT to use it too, the server has to keep those sign-ins.

**Start with UpKeep instead if a customer on its Enterprise plan asks first.** It is the smallest build: one token, pasted into the form Limble uses today, and nothing for our server to store.

## What the server needs before Connect works

- **A public https address.**
- **Two public documents:** `/.well-known/oauth-protected-resource` for the server and `/.well-known/oauth-authorization-server` for its sign-in.
- **Automatic registration** that accepts our callback, `https://aromatic-swordfish-453.convex.site/mcp/oauth/callback`, for an app without a secret, with PKCE (S256). Accepting hosted client documents too avoids a change later.
- **Vendor accounts linked on its own pages.** FES AI can't open a link or ask for a password in the middle of a tool call.
- **One shared set of tools, not a set per vendor.** Nineteen sets would bury the model.
- **Reads and changes in separate tools.** A tool that does both can never skip the approval card.
- **Answers within 8 seconds, opening the connection included, and within 4 MB.** FES AI stops waiting after 8 seconds and refuses a larger answer. The model reads 16,000 characters at a time. It counts, adds up and filters the rest on our server, when the answer is JSON.
- **Says when a list isn't all there.** `has_more`, `next_cursor` or `total_count` beside the list is enough. Without one, FES AI can only guess from a round number of rows.

## Roopairs gateway

It is public at `https://mcp.roopairs.com/mcp`, and our connect code reads what it publishes correctly. `packages/backend/tests/first-party-connect` runs that code on recorded copies.

1. **Register FES AI once, with the gateway owner's agreement.** It creates an app record there. An answer of 201 means our callback address is accepted. `invalid_redirect_uri` means the owner has to allow the address first.
2. **Add Roopairs to the list of integrations.** One entry, with the same one-click sign-in as FMX.
3. **Connect a test account and ask one question.**

## After connecting

- **Every call needs an approval, reads included.** A question that takes three lookups needs three approvals. Changing that for Roopairs is [a decision for David](decisions/roopairs-reads-without-asking.md).
- **Move to a hosted client document.** Today every click on Connect registers FES AI again. With one public document that describes FES AI, there is nothing to register. The [current MCP spec](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration) prefers it, and both Roopairs and Ecotrak say they support it. It may also get us past Ecotrak's refusal, but nobody has tried.
