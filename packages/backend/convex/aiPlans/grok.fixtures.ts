/* Made-up answers from xAI, in the shapes grok.ts reads. */

export const ADDRESS = {
  device: "auth.x.ai/oauth2/device/code",
  token: "auth.x.ai/oauth2/token",
  revoke: "auth.x.ai/oauth2/revoke",
  responses: "api.x.ai/v1/responses",
  models: "api.x.ai/v1/language-models",
} as const;

export const code = (more: Record<string, unknown> = {}) =>
  Response.json({
    device_code: "secret-device",
    user_code: "ABCD-1234",
    verification_uri: "https://accounts.x.ai/oauth2/device",
    verification_uri_complete: "https://accounts.x.ai/oauth2/device?user_code=ABCD-1234",
    interval: 5,
    expires_in: 600,
    ...more,
  });

export const tokens = (tag: string, more: Record<string, unknown> = {}) =>
  Response.json({
    access_token: `secret-access-${tag}`,
    refresh_token: `secret-refresh-${tag}`,
    token_type: "Bearer",
    expires_in: 21_600,
    ...more,
  });

export const oauthError = (error: string, status = 400) =>
  Response.json({ error, error_description: "No." }, { status });

/** The API's own shape: a name in `code`, words in `error`. */
export const apiError = (status: number, code: string, error: string, headers?: HeadersInit) =>
  Response.json({ code, error }, { status, headers });

export const badToken = () =>
  apiError(403, "unauthenticated:bad-credentials", "The OAuth2 access token could not be validated.");

export const modelEntry = (id: string, more: Record<string, unknown> = {}) => ({
  id,
  object: "model",
  created: 1,
  input_modalities: ["text", "image"],
  output_modalities: ["text"],
  capabilities: { reasoning_effort: ["low", "medium", "high"] },
  aliases: [],
  ...more,
});

const sse = (...events: Record<string, unknown>[]) =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "Content-Type": "text/event-stream" },
  });

const response = { id: "resp_1", object: "response", created_at: 1, model: "grok-test", output: [] };
const created = { type: "response.created", response: { ...response, status: "in_progress" } };
const usage = { input_tokens: 10, output_tokens: 5, total_tokens: 15 };
const completed = { type: "response.completed", response: { ...response, status: "completed", usage } };

const message = { type: "message", id: "msg_1", role: "assistant", status: "in_progress", content: [] };
const writing = [
  created,
  { type: "response.output_item.added", output_index: 0, item: message },
  { type: "response.output_text.delta", item_id: "msg_1", output_index: 0, content_index: 0, delta: "Check " },
  { type: "response.output_text.delta", item_id: "msg_1", output_index: 0, content_index: 0, delta: "the fan." },
];

/** The same words, for a request that wants them in one piece. */
export const answered = () =>
  Response.json({
    ...response,
    status: "completed",
    usage,
    output: [{ ...message, status: "completed", content: [{ type: "output_text", text: "Check the fan." }] }],
  });

/** An answer in words, from start to end. */
export const said = () => sse(...writing, completed);
/** The same answer, with the connection lost before the end. */
export const cutOff = () => sse(...writing);
/** The provider gives up partway, and may name why. */
export const gaveUp = (code?: string) =>
  sse(...writing, { type: "response.failed", response: { error: code ? { code, message: "No." } : null, usage } });
/** The same, told as an event of its own. */
export const brokeOff = (code: string) => sse(...writing, { type: "error", code, message: "No." });

const thought = { type: "reasoning", id: "rs_1", summary: [] };

/** A sealed thought, then a call of one tool. */
const calls = (name: string, input: Record<string, string>) => {
  const call = { type: "function_call", id: "fc_1", call_id: "call_1", name };
  return sse(
    created,
    { type: "response.output_item.added", output_index: 0, item: { ...thought, status: "in_progress" } },
    {
      type: "response.output_item.done",
      output_index: 0,
      item: { ...thought, status: "completed", encrypted_content: "sealed-thought" },
    },
    { type: "response.output_item.added", output_index: 1, item: { ...call, arguments: "", status: "in_progress" } },
    {
      type: "response.output_item.done",
      output_index: 1,
      item: { ...call, arguments: JSON.stringify(input), status: "completed" },
    },
    completed,
  );
};

export const looks = () => calls("look", { part: "fan" });
export const calculates = () => calls("calculate", { expression: "38 + 4" });
