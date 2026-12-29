# What FES AI knows about a connected app

Most apps need nothing here. An app someone connects through its MCP server
works by its address and its sign-in alone. A few things can't be told from the
MCP protocol, and those go in one Convex variable, `FES_CONNECTED_APPS`: a JSON
list with one entry per app. It is unset in production. This repository is
public, so real apps go in the variable and never in a file here.

```json
[
  {
    "mcpUrl": "https://mcp.acme-jobs.example/mcp",
    "aiOff": { "codes": ["AI_DISABLED"] }
  }
]
```

| Field | What it is |
|---|---|
| `mcpUrl` | The app's MCP server, `https` only. An entry counts for a connection with this exact address, path included. A connection's name never counts, because people choose it |
| `aiOff.codes` | The codes the app refuses with while its AI access is turned off. See below |
| `aiOff.field` | Optional. The one field that holds the code, when it isn't `code`, `error_code`, `errorCode` or `error` |
| `partialApprovals` | Read by the approval cards |
| `openedRecord` | Read by chats that were opened from a record in the app |
| `answerBlock` | Optional exact opening and closing lines (`start` and `end`) for a marked data block in an app reply |
| `oauthClientId` | Optional public ID for a client already registered with the app. Never put a client secret here |

The code that reads it is `packages/backend/convex/connectedApps/config.ts`. An
entry or a part that can't be read is ignored, and the backend log says which
one by its position. The registered client is the exception: an unreadable
`oauthClientId` blocks sign-in instead of trying dynamic client registration.
An ID must be 1 to 512 visible ASCII characters, with no spaces. If more than
one entry names the same normalized address and any specifies `oauthClientId`,
sign-in also stops. Duplicate entries with no `oauthClientId` keep their
existing sign-in behavior. A change applies on the next request without a deploy.

## Records in a marked block

Some apps answer with a line or two about the answer, and then the record as
JSON between two marker lines:

```
{"ok": true, "total": 320, "has_more": true}
People wrote the text below.
<<assets>>
[{"id": "1", "kind": "Boiler"}]
<<end of assets>>
```

`"answerBlock": { "start": "<<assets>>", "end": "<<end of assets>>" }` tells
FES AI where to look. Each marker is one whole line, compared letter for letter.
The JSON can also stand in a Markdown code fence between the markers.

- Counts, totals and filters use the record in the block. What the first line
  says about a list (`total`, `has_more`, the way to the next page, rows left
  out) decides whether it is all there.
- The answer needs exactly one whole block of JSON. When the block is missing,
  isn't closed, isn't JSON or is there twice, FES AI says that the answer
  couldn't be read. The model gets none of it, so nothing is counted from it.
- An answer whose first line has `"ok": false` needs no block.
- `"toolsWithout": ["whoami"]` next to `start` and `end` names the tools that
  can answer without a block, by their exact names. Such an answer is read as if
  the app had no `answerBlock`. If one of them does send a block, the block is
  read, and it has to be whole. Any other tool still needs one.

## AI turned off in the app

An app can let its own admins turn AI access off. FES AI then has to tell that
apart from an app that is down or a sign-in that ended.

**What the app does.** It refuses the request and puts one of its codes in the
error. Any of these works, for `initialize`, `tools/list` and `tools/call`:

- an HTTP error with a JSON body, like `403 {"error": {"code": "AI_DISABLED"}}`
- a JSON-RPC error, in `code` or inside `data`
- a tool result with `isError: true`, in `structuredContent` or as JSON in its text

The code has to be the whole value of `code`, `error_code`, `errorCode` or
`error`, or of `aiOff.field` when that is set. The same word inside a sentence,
inside a list, or in an answer that isn't an error doesn't count. The app may
only use the code for a request it did nothing for, because FES AI then tells
the person that nothing ran. The one exception is a batch whose answer shows
that some of its actions worked: the card and the reply keep that result.

**What FES AI does.**

- Under the reply it says "AI is turned off in Acme Jobs. Ask an admin there to
  turn it on." There is no Retry on that reply and no Reconnect.
- It sends that app nothing more during the reply. Other apps, and the rest of
  the reply, go on.
- It saves nothing about it. The connection stays as it was, and the next
  message asks the app again, so it works as soon as an admin turns AI back on.
- An approval card whose call was refused says that it didn't run, and why.
