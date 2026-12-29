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
| `checkSignIn` | Optional, `true` or `false`. Checks the saved sign-in before each reply. See "Sign-ins that end for good" |
| `partialApprovals` | Read by the approval cards |
| `openedRecord` | Read by chats that were opened from a record in the app |
| `answerBlock` | Optional exact opening and closing lines (`start` and `end`) for a marked data block in an app reply |
| `oauthClientId` | Optional public ID for a client already registered with the app. Never put a client secret here |
| `approvalReads` | Optional exact single-record reads that can supply earlier values for later approval cards |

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
- A list that ends with a text such as `"…400 total"` or `"…12 more"` was cut
  short by the app. That text isn't counted as a row, and the list is never
  called complete. In a list of plain texts, one that reads like `"…12 more"`
  may be real, so it stays a row.
- `"shortened": true` on the first line says that the app left something out.
  The reply then gets a sentence about it, unless it already has the one about
  a list that isn't all there. Only the value `true` counts.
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

It also works when FES AI renews a sign-in that has run out: the token endpoint
answers with an error whose JSON body has the code, next to the OAuth `error` if
there is one. An answer with `invalid_grant` is the exception: the code never
counts there. With HTTP 400 the sign-in has ended, and with a status like 503
FES AI says that it couldn't be renewed just now.

The code has to be the whole value of `code`, `error_code`, `errorCode` or
`error`, or of `aiOff.field` when that is set. The same word inside a sentence,
inside a list, or in an answer that isn't an error doesn't count. The app may
only use the code for a request it did nothing for, because FES AI then tells
the person that nothing ran. There are two exceptions. A batch whose answer shows
that some of its actions worked keeps that result, on the card and in the reply.
And an app that cuts a call off without knowing whether it ran can say so with
`"outcome": "unknown"` in the JSON-RPC error's `data`, or at the top of a
result with `isError`: the card then says that the result couldn't be confirmed,
and the call isn't sent again. For any other error the card says that the app
answered with an error.

**What FES AI does.**

- Under the reply it says "AI is turned off in Acme Jobs. Ask an admin there to
  turn it on." There is no Retry on that reply and no Reconnect.
- It sends that app nothing more during the reply. Other apps, and the rest of
  the reply, go on.
- It saves nothing about it. The connection and its sign-in stay as they were,
  also when the sign-in couldn't be renewed because of it, and the next
  message asks the app again, so it works as soon as an admin turns AI back on.
- An approval card whose call was refused says that it didn't run, and why.

## Values from an approved read

Without an `approvalReads` rule, a change card shows only the requested values.
An app that supplies a marked record may opt in:

```json
{
  "mcpUrl": "https://mcp.acme-jobs.example/mcp",
  "answerBlock": { "start": "<example_data>", "end": "</example_data>" },
  "approvalReads": [{
    "readTool": "lookup_job",
    "readAction": { "path": ["action"], "value": "get" },
    "readId": ["jobId"],
    "recordId": ["id"],
    "fields": ["status", "note"],
    "writes": {
      "update_job": {
        "action": { "path": ["action"], "value": "update" },
        "id": ["jobId"],
        "changes": ["changes"]
      }
    }
  }]
}
```

The read tool and action must be read-only on the app, not a preview or dry run
of a write. The app must answer successfully with a JSON header that has
`"ok": true` followed by one marked block containing the single record.
Reads with warnings, pagination or incomplete data don't supply earlier values.
Paths name exact object keys, not patterns or list positions. The two calls and
the returned record must all use the same ID and type. Only listed scalar fields
proposed on the write can appear in the comparison.

FES AI does not make a read to fill the card. It looks for a read the person
already approved in the same private chat, with the same connection settings,
in the past 30 minutes. The card shows when those values were last read. A new
read that changes the comparison requires a fresh approval. Reads from another
chat, a list, or a preview do not count.

## Sign-ins that end for good

Some apps end every saved sign-in when their admins turn access off, and don't
bring them back when it is on again. Without a check, the person first gets a
reply that couldn't use the app, and Reconnect only under it. With
`"checkSignIn": true`, FES AI finds out before it asks the model.

- At the start of each reply it lists the app's tools once. The model's own
  calls in that reply reuse the list.
- If the app refuses the sign-in, no model is asked. The chat shows Reconnect
  and says that the message is saved. Once the person has signed in there, the
  message is answered by itself. If they signed in somewhere else, the chat
  offers "Answer now". "Answer without it" starts the reply without the app.
- Only a clear refusal counts: HTTP 401, or an OAuth server that turns the
  renewal down, like with `invalid_grant`. A refusal with one of the
  `aiOff.codes` doesn't, unless it is `invalid_grant`. An app that is slow,
  down, too busy or answers 403 is not marked as signed out, and the reply goes
  on.
- A reply waits at most 1.5 seconds for this (`SIGN_IN_CHECK_MS`). The check
  runs beside the other preparation, so often less of it is noticed.
- A reply is held once. Later in the same chat, only a message that tags or
  names the app is held again, until the person has signed in.
- A reply that an approval started isn't checked. Its card already says when a
  new sign-in is needed.

Nothing has to be remembered from the time AI was off, so it also works when
nobody chatted then. The price is one extra `initialize` and `tools/list` per
message to that app, for the people who connected it.
