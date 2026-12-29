import { httpRouter } from "convex/server";

import { clerkWebhook } from "./clerk";
import { composioCallback, composioWebhook } from "./connectors/http";
import { vercelDeployHook } from "./deployment";
import { receiveNotice } from "./hostApps/notices";
import { streamAssistant, streamAssistantOptions } from "./inference";
import { integrationScanCallback } from "./integrationScan";
import {
  streamLockedTurn,
  streamLockedTurnOptions,
} from "./lockedInference";
import { mcpOAuthCallback } from "./mcpOAuthFlow";
import { attachmentDownload, attachmentDownloadOptions } from "./sharing/viewer";
import { uploadFile, uploadFileOptions } from "./uploads/ownership";

const http = httpRouter();

// Attachment downloads for people reading a chat they don't own (chat
// sharing, flag FES_THREAD_AUDIENCES). Re-checks access on every request;
// closed while the flag is off. See convex/sharing/viewer.ts.
http.route({
  path: "/sharing/attachment",
  method: "GET",
  handler: attachmentDownload,
});

http.route({
  path: "/sharing/attachment",
  method: "OPTIONS",
  handler: attachmentDownloadOptions,
});

// Every client upload lands here: generateUploadUrl hands out a one-use URL
// to this route, which stores the file and records who uploaded it.
// See convex/uploads/ownership.ts.
http.route({
  path: "/uploads/file",
  method: "POST",
  handler: uploadFile,
});

http.route({
  path: "/uploads/file",
  method: "OPTIONS",
  handler: uploadFileOptions,
});

http.route({
  path: "/assistant-stream",
  method: "POST",
  handler: streamAssistant,
});

// Locked threads generate in the tab that holds the key, so this one really
// is client-anchored: the browser POSTs its opened transcript and reads the
// reply back down the same connection. Nothing about the turn is stored on
// the way through. See convex/lockedInference.ts.
http.route({
  path: "/locked-stream",
  method: "POST",
  handler: streamLockedTurn,
});

http.route({
  path: "/locked-stream",
  method: "OPTIONS",
  handler: streamLockedTurnOptions,
});

// MCP OAuth redirect target. The provider sends the user back here with a code
// after they approve; the handler exchanges it for tokens and stores them.
http.route({
  path: "/mcp/oauth/callback",
  method: "GET",
  handler: mcpOAuthCallback,
});

// Same dance for the console's tool scanner: a short-lived, scan-scoped grant
// so an OAuth-protected MCP server can be tools/list-ed during registration.
http.route({
  path: "/mcp/oauth/scan-callback",
  method: "GET",
  handler: integrationScanCallback,
});

// Composio's hosted connect flow lands here after the user links an account
// (Settings > Connectors or a Composio store listing). The handler matches
// the stored attempt and confirms ACTIVE with Composio before going live.
http.route({
  path: "/composio/oauth/callback",
  method: "GET",
  handler: composioCallback,
});

// Composio project webhook (signed). Expired accounts flip to "Needs
// reconnect". Set COMPOSIO_WEBHOOK_SECRET from the webhook subscription.
http.route({
  path: "/composio/webhook",
  method: "POST",
  handler: composioWebhook,
});

// Vercel deployment webhook → records the live production version so clients
// get pushed an "update available" prompt.
http.route({
  path: "/api/deploy-hook",
  method: "POST",
  handler: vercelDeployHook,
});

http.route({
  path: "/assistant-stream",
  method: "OPTIONS",
  handler: streamAssistantOptions,
});

// Clerk webhook (signed by Svix). Keeps the clerkUsers mirror of verified
// addresses and names current, and ends the seats of deleted accounts. Set
// CLERK_WEBHOOK_SECRET from the endpoint.
http.route({
  path: "/api/clerk-webhook",
  method: "POST",
  handler: clerkWebhook,
});

// A host app's server says whether AI is on or off in a company of its own.
// Signed by the app; refused while FES_HOST_APPS is unset.
http.route({
  path: "/host-apps/notice",
  method: "POST",
  handler: receiveNotice,
});

export default http;
