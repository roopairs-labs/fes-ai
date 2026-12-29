import { APICallError, RetryError } from "ai";
import { expect, test } from "vitest";

import { providerStreamError } from "../inference/turnErrors";
import { directRefusalMessage } from "./refusals";

const refused = (statusCode: number, error: Record<string, unknown>) =>
  new APICallError({
    message: String(error.message ?? "No."),
    url: "https://provider.test",
    requestBodyValues: {},
    statusCode,
    responseBody: JSON.stringify({ error }),
  });

const NO_MONEY = "out of credit or at its spending limit";
const TOO_FAST = "limiting how much your key can do";
const NOT_ALLOWED = "won't let your key use this model";

test.each([
  ["openai", 429, { type: "insufficient_quota", code: "credit_balance_exhausted" }, NO_MONEY],
  ["openai", 429, { type: "insufficient_quota", code: "insufficient_quota" }, NO_MONEY],
  ["openai", 429, { type: "requests", code: "project_spend_limit_exceeded" }, NO_MONEY],
  ["openai", 429, { type: "requests", code: "organization_usage_limit_exceeded" }, NO_MONEY],
  ["openai", 429, { type: "requests", code: "rate_limit_exceeded" }, TOO_FAST],
  ["openai", 401, { type: "invalid_request_error", message: "Missing scopes: api.responses.write" }, NOT_ALLOWED],
  ["openai", 404, { type: "invalid_request_error", code: "model_not_found" }, NOT_ALLOWED],
  ["anthropic", 402, { type: "billing_error" }, NO_MONEY],
  ["anthropic", 400, { type: "invalid_request_error", message: "Your credit balance is too low." }, NO_MONEY],
  ["anthropic", 429, { type: "rate_limit_error", details: { error_code: "enforced_spend_limit_reached" } }, NO_MONEY],
  ["anthropic", 429, { type: "rate_limit_error" }, TOO_FAST],
  ["anthropic", 403, { type: "permission_error" }, NOT_ALLOWED],
] as const)("%s says %i %o", (provider, status, error, said) => {
  const message = directRefusalMessage(provider, refused(status, error));
  expect(message).toContain(said);
  expect(message).toContain(provider === "openai" ? "OpenAI" : "Anthropic");
});

test.each([
  ["openai", 429, { type: "response.failed", response: { error: { code: "insufficient_quota", message: "No." } } }, NO_MONEY],
  ["openai", 429, { type: "error", error: { code: "rate_limit_exceeded", message: "No." } }, TOO_FAST],
  ["anthropic", 500, { type: "billing_error", message: "No." }, NO_MONEY],
  ["anthropic", 500, { type: "rate_limit_error", message: "No." }, TOO_FAST],
] as const)("%s opens the stream with it (%i)", (provider, statusCode, body, said) => {
  const error = new APICallError({
    message: "No.", url: "https://provider.test", requestBodyValues: {}, statusCode, responseBody: JSON.stringify(body),
  });
  expect(directRefusalMessage(provider, error)).toContain(said);
});

test("the last try is the one that counts", () => {
  const last = refused(429, { type: "insufficient_quota" });
  const error = new RetryError({ message: "Failed after 3 attempts.", reason: "maxRetriesExceeded", errors: [last] });
  expect(directRefusalMessage("openai", error)).toContain(NO_MONEY);
});

test.each([
  ["openai", { type: "error", error: { type: "requests", code: "rate_limit_exceeded", message: "Slow down." } }, TOO_FAST],
  ["openai", { type: "response.failed", response: { error: { code: "insufficient_quota", message: "No." } } }, NO_MONEY],
  ["anthropic", { type: "rate_limit_error", message: "Slow down." }, TOO_FAST],
] as const)("%s says so partway through a reply", (provider, streamed, said) => {
  expect(directRefusalMessage(provider, providerStreamError(streamed))).toContain(said);
});

test.each([
  refused(400, { type: "invalid_request_error", message: "The prompt is too long." }),
  refused(500, { type: "server_error" }),
  refused(529, { type: "overloaded_error" }),
  new Error("Something of ours."),
])("another failure has no advice of its own", (error) => {
  expect(directRefusalMessage("anthropic", error)).toBeNull();
});
