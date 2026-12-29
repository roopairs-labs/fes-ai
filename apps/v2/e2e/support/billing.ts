import type { APIRequestContext } from "@playwright/test";

import type { setBillingFixture } from "./autumn";
import type { Person } from "./people";
import { OUTSIDE_URL } from "./server";

/* The Autumn stand-in (autumn.ts), as a test sets it up and reads it back.
   A workspace pays for everyone with a seat in it, so its record is kept
   under the workspace, never under a person. */

/** The Autumn customer that every seat in this person's workspace draws from. */
export function billingCustomerId({ workspaceId, email }: Person): string {
  if (!workspaceId) throw new Error(`${email} has no workspace, so nothing pays for them.`);
  return `workspace_${workspaceId}`;
}

export function billingAccount(request: APIRequestContext, customerId: string) {
  const url = `${OUTSIDE_URL}/billing-fixture?id=${encodeURIComponent(customerId)}`;
  return {
    /** Replaces the whole record, and starts its call counts again. */
    async set(data: Parameters<typeof setBillingFixture>[1]) {
      const response = await request.put(url, { data });
      if (!response.ok()) throw new Error(`Setting up billing failed: ${await response.text()}`);
    },
    /** `null` when the app has never been charged or set up under this customer. */
    read: async () => (await request.get(url)).json(),
  };
}
