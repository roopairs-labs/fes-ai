import { expect as baseExpect, test as base } from "@playwright/test";

import { PERSON_COOKIE, personCookie } from "./clerk-browser";
import type { Reply } from "./model";
import type { NewPerson, Person } from "./people";
import { baseURL, OUTSIDE_URL } from "./server";

/** A reply takes about three seconds to show, and longer on a busy machine.
 *  Playwright's own limit is five. */
export const expect = baseExpect.configure({ timeout: 15_000 });

type Fixtures = {
  /** Makes a new person without signing them in. They can use the sign-in form,
   *  with their email and any password. */
  addPerson: (person?: NewPerson) => Promise<Person>;
  /** Makes a new person and signs this browser in as them. Without options
   *  they own a new, empty workspace. Call it before `page.goto`. */
  signIn: (person?: NewPerson) => Promise<Person>;
  /** Sets what the model answers to one message. Both browsers share the
   *  model, so a message whose reply changes needs its own words in each. */
  setReply: (reply: Reply) => Promise<void>;
  staysOnThisMachine: void;
};

export const test = base.extend<Fixtures>({
  addPerson: async ({ request }, provide) => {
    await provide(async (options = {}) => {
      const response = await request.post(`${OUTSIDE_URL}/people`, { data: options });
      if (!response.ok()) throw new Error(`Making a test person failed: ${await response.text()}`);
      return response.json();
    });
  },
  signIn: async ({ addPerson, context }, provide) => {
    await provide(async (options) => {
      const person = await addPerson(options);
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
        /* Only addresses with a host. WebKit also asks about blob: ones,
           like the preview of a picture someone attaches. */
        ({ protocol, hostname }) =>
          protocol.startsWith("http") && hostname !== "localhost" && hostname !== "127.0.0.1",
        (route) => route.abort(),
      );
      await provide();
    },
    { auto: true },
  ],
});
