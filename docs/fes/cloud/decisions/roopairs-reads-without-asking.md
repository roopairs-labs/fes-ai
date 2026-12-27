# Should chat read Roopairs records without asking each time?

**Pick: B.** Skip the approval card for a checked list of Roopairs read tools. Everything else still asks.

Nothing changes until David says yes, because this relaxes a safety check. It also only matters once Roopairs can be connected ([plan](../first-party-mcps.md)).

## Today

Chat asks before every call to a connected server, even one that only looks something up. The reason is sound: any server can label a tool "read only", so the app doesn't trust the label. The cost is that a question needing three lookups needs three approvals. Incognito chats and read-only agents don't ask. They can't call connected servers at all.

## Options

| | What changes | Good | Bad |
|---|---|---|---|
| A. Keep asking | Nothing | No risk, no work | Slow for everyday questions |
| **B. Checked list** | Reads on our list run at once, only on the exact Roopairs address | Fast answers. Creating, changing, sending and deleting still ask | Someone has to read the code of each tool on the list, and nothing tells us when one changes. Incognito chats and read-only agents could read Roopairs records too. The approval card also stops text hidden in a web page or a job note from making chat read records, and B removes it for the listed reads |
| C. Trust the label | Any tool a server calls "read only" runs at once | Least work, helps every server | One wrong or dishonest label lets chat change records without a yes |

## Why B

- We own the gateway, so we can check what each tool does. We can't do that for MaintainX or FMX.
- [Our notes from December 22](../../research/precedent.md) say the gateway keeps reads, changes and deletions in separate tools. A list of reads is only possible with that split.
- The app already has the mechanism: an exceptions list in `packages/backend/convex/agentKit/policy.ts`, empty today.

## What B takes

1. Our backend marks a connection as Roopairs only when its address is exactly `https://mcp.roopairs.com/mcp`. A name typed by a person never counts.
2. Each read tool goes on the list by its exact name, with a note on who checked it and when.
3. A decision on whether incognito chats and read-only agents stay blocked, and on which links chat may open once Roopairs records are in the conversation.
4. Tests show that a listed read runs, that an unlisted tool asks, and that the same tool name on another address asks.

Live dashboards that refresh with nobody watching keep their own list, which stays empty.
