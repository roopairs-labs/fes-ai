import { test as base } from "@playwright/test";

import { PERSON_COOKIE, personCookie } from "./clerk-browser";
import type { Reply } from "./model";
import type { NewPerson, Person } from "./people";
import { baseURL, OUTSIDE_URL } from "./server";

export { expect } from "@playwright/test";

type Fixtures = {
  /** Makes a new person and signs this browser in as them. Without options
   *  they own a new, empty workspace. Call it before `page.goto`. */
  signIn: (person?: NewPerson) => Promise<Person>;
  /** Sets what the model answers to one message. Both browsers share the
   *  model, so a message whose reply changes needs its own words in each. */
  setReply: (reply: Reply) => Promise<void>;
  staysOnThisMachine: void;
};

export const test = base.extend<Fixtures>({
  signIn: async ({ context, request }, provide) => {
    await provide(async (options = {}) => {
      const response = await request.post(`${OUTSIDE_URL}/people`, { data: options });
      if (!response.ok()) throw new Error(`Making a test person failed: ${await response.text()}`);
      const person: Person = await response.json();
      await context.addCookies([{ name: PERSON_COOKIE, value: personCookie(person), url: baseURL }]);
      return person;
    });
  },
  setReply: async ({ request }, provide) => {
    await provide(async (reply) => {
      const response = await request.put(`${OUTSIDE_URL}/replies`, { data: reply });
      if (!response.ok()) throw new Error(`Setting a reply failed: ${await response.text()}`);
    });
  },
  staysOnThisMachine: [
    async ({ context }, provide) => {
      await context.route(
        ({ hostname }) => hostname !== "localhost" && hostname !== "127.0.0.1",
        (route) => route.abort(),
      );
      await provide();
    },
    { auto: true },
  ],
});
