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
