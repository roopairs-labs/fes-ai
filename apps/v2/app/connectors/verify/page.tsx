"use client";

import { Suspense } from "react";

import { VerifyConnector } from "./verify-connector";

/* Where Composio's callback identity verifier sends the sign-in window once
   the provider says yes. The connection only goes live after this signed-in
   page vouches for who came back (connectors.flow.completeVerifiedAuth). */
export default function VerifyConnectorPage() {
  return (
    <Suspense>
      <VerifyConnector />
    </Suspense>
  );
}
