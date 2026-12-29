/* Public functions that skip the membership gate on purpose, each with the
   reason. Everything else that is public must be built with the guarded
   builders in membership/guard.ts or call requireMember /
   requirePlatformAdmin itself. tests/membershipCoverage.test.ts enforces
   this, and scripts/guardPublicFunctions.ts reads this list when it
   rewrites imports. Keys are "module/path:exportName".

   Share links (threads:getSharedThread, documents:getSharedDocument,
   html:getSharedArtifact) are deliberately NOT here: they use the guarded
   builders, so in invite_only mode only an active member of any workspace
   can open one, and in explicit "public" mode they stay open to anyone. */

export const PUBLIC_ALLOWLIST: Readonly<Record<string, string>> = {
  "billing/workspace:view": "Reactive view of the authenticated caller’s active billing seat; no seat returns null.",
  "autumn:listProducts": "Public plan catalog; workspace-specific pricing requires the caller’s active seat.",
  // Public listings and shell config with no per-user data.
  "integrationStore:listStore": "Public integration store listing; installs only shown to the signed-in caller.",
  "skillStore:listStore": "Public skill store listing; installs only shown to the signed-in caller.",
  "deployment:current": "App version for stale-tab reloads; must work on every page, including request access.",
  "features:get": "Which features are configured, and how many free messages a day; no user data.",

  // HTTP endpoints that cannot carry a Convex session.
  "inference:streamAssistantOptions": "CORS preflight; browsers send no credentials.",
  "lockedInference:streamLockedTurnOptions": "CORS preflight; browsers send no credentials.",
  "sharing/viewer:attachmentDownloadOptions": "CORS preflight; browsers send no credentials.",
  "sharing/viewer:attachmentDownload": "Reader download; checks the audience flag first, then requires an existing active seat (never bootstraps one), then thread access.",
  "uploads/ownership:uploadFileOptions": "CORS preflight; browsers send no credentials.",
  "uploads/ownership:uploadFile": "Upload route; the one-use ticket from a guarded generateUploadUrl call is the credential, and the stored file is recorded to the ticket's owner.",
  "clerk:clerkWebhook": "Clerk webhook, verified by its signing secret.",
  "connectors/http:composioWebhook": "Composio webhook, verified by its signature.",
  "connectors/http:composioCallback": "OAuth redirect back from Composio; bound to state from a guarded start action.",
  "mcpOAuthFlow:mcpOAuthCallback": "OAuth redirect back from an MCP server; bound to state from a guarded start action, stores nothing, and sends the browser on to the signed-in page that finishes it.",
  "integrationScan:integrationScanCallback": "OAuth redirect for a tool scan; bound to state from a guarded start action, stores no token, and sends the browser on to the signed-in page that finishes it.",
  "deployment:vercelDeployHook": "Vercel deploy webhook, verified by its secret.",

  // The membership flow itself: reachable before someone is a member.
  "membership/access:me": "Tells the UI whether to show request access or an invite to the caller's own confirmed address; never returns other people's data.",
  "membership/access:requestAccess": "Signed-in non-members ask for access here; email bound to a verified address.",
  "membership/access:askAgain": "Someone approved whose invite no longer works asks for a new one; it only reopens the caller's own request.",
  "membership/invites:preview": "Invite landing page before sign-in; the link is the credential, and the full address shows only while it is valid.",
  "membership/invites:accept": "Signed-in invitee joins here; email must match the invite.",
  "hostApps/signIn:redeem": "Sign-in with a host app's pass, before there is a session; off without FES_HOST_APPS, and the signed one-use pass is the credential.",
  "hostApps/sessions:expectTicket": "Our web app says which sessions someone has before Clerk makes a ticket for them; works once per used pass, and can only narrow which sessions count as their own.",
  "hostApps/sessions:begin": "Ties the caller's own new session to the pass that opened it; reachable from a session that has ended, so that a new pass can replace it.",
  "hostApps/notices:receiveNotice": "A host app's server says AI is on or off in a company; off without FES_HOST_APPS, and verified by its signature.",
};

/* Public functions a library builds for us, so they can't use the guarded
   builders. Each runs the same gate inside its implementation; the reason
   says where. */
export const GATED_IN_IMPLEMENTATION: Readonly<Record<string, string>> = {
};
