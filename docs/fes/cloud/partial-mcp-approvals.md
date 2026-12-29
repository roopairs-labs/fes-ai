# Selective MCP approvals

An app must opt in for a specific MCP endpoint and tool. The setting lives in the server-side `FES_CONNECTED_APPS` config, not in a connection form, tool annotations, `tools/list` metadata, or model arguments. With no setting for that endpoint and tool, the approval and call are unchanged. Existing saved cards are not upgraded.

```json
[
  {
    "mcpUrl": "https://mcp.acme-jobs.example/mcp",
    "partialApprovals": {
      "update_job": {
        "changes": "changes",
        "metaKey": "example.com/approved-fields",
        "listMode": "positional-patch"
      }
    }
  }
]
```

Only configure tools whose documented patch contract leaves omitted fields unchanged. `changes` names the argument containing **only** mutable data. Record identities, row selectors and every other fixed argument must be outside it and are displayed but never selectable. Use the top-level `changes` form only for tools whose calls all support that patch contract. An absent change argument or empty change object uses the ordinary full-call approval without metadata for field selection. An unsupported change shape is refused, never silently sent as a full update.

## Tools with several actions

Use the `singleRecord` form when the same tool can run updates and other actions:

```json
{
  "job_change": {
    "singleRecord": {
      "changes": "body",
      "metaKey": "example.com/approved-fields",
      "fixed": { "action": "update" },
      "recordId": ["params", "id"],
      "fields": ["title", "note"]
    }
  }
}
```

- `fixed` sets one or more top-level arguments to exact JSON scalar values. In this example, `action` must be the string `update`. No action is inferred.
- `recordId` is a path under its own top-level argument. Here `params` must contain only `id`. The ID must be a positive safe integer or a 1–200 character string of letters, digits, underscores or hyphens. The app must treat it as exactly one record.
- `fields` names which top-level properties in `changes` are selectable. Use `"scalars"` only if the app guarantees that every scalar property in `changes` can be patched independently. Either form accepts only strings, finite numbers, booleans and `null`, never lists or objects. Do not set `listMode` here.
- If the call has an extra argument, a different action, any unlisted or non-scalar change, no single ID, or no changes, the **whole exact call** needs ordinary approval. It displays no field ticks, sends nothing before approval, and sends no field-selection metadata afterward. An unreadable rule also uses ordinary approval; it never becomes a tool-wide opt-in.
- A pending field approval does not convert to whole-call approval when its rule changes. It is cancelled. Ask again to see the new card.

`singleRecord` is the only key for this form. Do not also set top-level `changes` for that tool, even when preparing a configuration for a different release. Older builds do not recognize this form and cannot turn it into a tool-wide opt-in.

## Selection and wire contract

- The card binds to the original canonical call, current-values snapshot and server revision, and saves the listed `inputSchema`. Approving a card sends names, not editable values. The single-field case still reads **Approve**. With several fields, all boxes start unchecked and **Approve** stays disabled until a field is selected.
- The server selects exact saved values, keeps all fixed arguments and removes unselected fields. A regular value is atomic, including an object or a list of scalars. No defaults are inserted and no values are rewritten. Selections and outcomes are persisted with the original card.
- Lists of records require explicit `listMode: "positional-patch"`. One `list.field` applies to that field wherever it is present in the original rows. If the changes argument is itself a row list, use `<changes argument>.field`. A retained list preserves the exact row count and order, and each row must retain at least one selected field. An entirely unselected list property is omitted only under the contract that omission leaves it unchanged. Literal dots in individual names, mixed row/scalar lists, deeper row lists, and more than 200 field names or a name over 200 characters are refused.
- Tools that replace whole lists, infer deletion from omitted values, or need selectors inside their change lists must not opt into positional patching. There is no sparse update, automatic rebuild, row-add or row-remove support for such a tool. A future replacement mode needs a trusted complete current snapshot, explicit row identity and verbatim preservation of every unselected value.
- The **entire** projected argument object must validate, including fixed arguments, before the continuation is queued. Absent, malformed, oversized or unsupported schemas fail closed on the card. Supported schemas are bounded, self-contained draft 2020-12 (default) or draft-07, with ordinary object, array, scalar, conditional and composition constraints. References, arbitrary regexes (including `patternProperties`), formats and unknown keywords are not accepted. The continuation reads a fresh listing and cancels if its schema changed. The comparator uses the original listing, never the shortened version shown to the model.
- The existing exact-call continuation consumes the approval once and rechecks access just before transport. `tools/call.params._meta[metaKey]`, when configured, is the array of approved names. The optional key must be application-namespaced; prefixes and suffixes follow [MCP 2025-06-18 General fields](https://modelcontextprotocol.io/specification/2025-06-18/basic#meta) and protocol-reserved namespaces are refused. The partial call requires the app to negotiate 2025-06-18. Other approved metadata sources may coexist, but duplicate keys refuse the call.

For example, approving only `status` from `{ "jobId": 1042, "changes": { "status": "Ready", "note": "Check first" } }` sends:

```json
{
  "name": "update_job",
  "arguments": { "jobId": 1042, "changes": { "status": "Ready" } },
  "_meta": { "example.com/approved-fields": ["status"] }
}
```

## App outcome contract

The app may confirm a write using [MCP `structuredContent`](https://modelcontextprotocol.io/specification/2025-06-18/server/tools#structured-content), with `appliedChanges` shaped like the projected change argument. This must represent values actually changed by the app, **not** an echo of the requested values. The card only confirms a field when the successful response supplies the exact approved value for each of its affected rows. A receipt may omit fields it cannot confirm. If it reports a field not sent or an incompatible row shape, the whole receipt is untrusted. A recognized `isError: true` refusal with `{ "ok": false, "kind": "fields_not_requested", "fields": ["status"], "message": "…" }` encoded in `content[0].text` is recorded as refused, never as applied.

A plain-text success, missing receipt or different value is not confirmation. Once a decision is saved, the card replaces the waiting line with the approved count (for example, **You approved 1 of 2 changes**). Only confirmed fields say **Changed**. The card and the model's outcome context distinguish approved but unconfirmed fields from fields not approved and left out of the write. The original card remains readable and the first outcome wins. The history uses that saved outcome instead of replaying the proposal or a generic success chip.
