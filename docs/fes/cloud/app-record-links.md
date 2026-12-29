# Open a new chat from an app record

Link to `/open-record` with five fragment parameters. For example, an app called
Acme Jobs can build a link to job 1042 like this:

```js
const fields = new URLSearchParams({
  endpoint: "https://jobs.acme.example/mcp",
  kind: "job",
  id: "1042",
  label: "Job 1042",
  url: "https://jobs.acme.example/jobs/1042",
});
const href = `https://assistant.example/open-record#${fields}`;
```

Use your FES AI site's origin instead of `https://assistant.example`. Use the
configured HTTPS MCP endpoint (without a query or fragment) and an HTTPS record
URL on that exact origin. Each parameter must be present once. The kind is a
short machine name, the ID an opaque identifier up to 128 characters, and the
label a human-readable name up to 100 characters. Do not put credentials in the
link.

The recipient must already have one active matching connection. The record
isn't attached until they review the app and record and choose **Start chat with
record**. The chat starts without a message or tool call. If chat messages are
shared, the record attachment itself does not appear on the shared page.

Each message and reply keeps a server-written reference to the page of the
confirmed chat when the message is sent (or queued). A retry uses that same
reference, not the newest chat the person opened. The attachment is immutable;
the reference points to that private chat's attachment instead of duplicating
the label, URL, or record ID on every message. A locked chat seals the attachment
and does not send record context to the model. An owner-created branch has its
own private copy; shared readers and copies made from a shared link do not get
the reference or attachment.

An app can opt in to record context on `tools/call` by setting `openedRecord`
to `{"metaKey":"acme.example/opened-record"}` in its `FES_CONNECTED_APPS`
entry. `_meta` then carries `{"kind":"job","id":"1042"}` under that key only
on calls to the same saved connection and exact endpoint. An approval answered
later still uses the record of the message that prompted it. Without an opt-in
key or the saved record, FES AI omits the metadata.

Use the label for the name shown in chat; the internal ID is for calls to the
app, not for answers. When an app result only supplies an internal ID, the
assistant is instructed to say “the record” instead. If the app refuses a
change outside the open record, FES AI reports that nothing changed and stops
dispatching tool calls to that endpoint for the rest of the turn.
