import { describe, expect, test } from "vitest";

import { INTEGRATIONS } from "../integrationRegistry/entries";
import { appAccess } from "./appAccess";

const GOOGLE = "https://www.googleapis.com/auth";

/** What Composio asks for by default, from docs.composio.dev/toolkits/<app> on
 *  December 27, 2026. Anything outside it can show "This app is blocked". */
const COMPOSIO_DEFAULTS: Record<string, string[]> = {
  gmail: [
    "https://mail.google.com/",
    `${GOOGLE}/userinfo.email`,
    `${GOOGLE}/userinfo.profile`,
    `${GOOGLE}/contacts.readonly`,
    `${GOOGLE}/contacts.other.readonly`,
    `${GOOGLE}/user.emails.read`,
  ],
  googlecalendar: [`${GOOGLE}/calendar`, `${GOOGLE}/calendar.events`],
  googlesheets: [`${GOOGLE}/spreadsheets`, `${GOOGLE}/drive`, `${GOOGLE}/userinfo.email`],
  googledrive: [`${GOOGLE}/drive`, `${GOOGLE}/userinfo.email`],
  outlook: [
    "Calendars.Read",
    "Calendars.ReadWrite",
    "Calendars.ReadWrite.Shared",
    "Contacts.ReadWrite",
    "Chat.ReadWrite",
    "Mail.Read",
    "Mail.ReadWrite",
    "Mail.Send",
    "MailboxSettings.Read",
    "MailboxSettings.ReadWrite",
    "offline_access",
    "User.Read",
  ],
};

describe.each(Object.entries(COMPOSIO_DEFAULTS))("%s", (toolkit, defaults) => {
  const access = appAccess(toolkit)!;

  test("asks only for permissions Composio already asks for", () => {
    expect(defaults).toEqual(expect.arrayContaining([...access.scopes]));
  });

  test("offers no tool that deletes mail or files for good", () => {
    const allowed = /_DELETE_(SHEET|DIMENSION|CHART|EVENT|CALENDAR_EVENT)$/;
    const deleting = access.tools.filter((tool) => /DELETE|PERMANENT|EMPTY/.test(tool));
    expect(deleting.filter((tool) => !allowed.test(tool))).toEqual([]);
  });

  test("lists each tool once", () => {
    expect(new Set(access.tools).size).toBe(access.tools.length);
  });

  test("says on its card what the sign-in asks for", () => {
    const entry = INTEGRATIONS.find(
      (app) =>
        app.status === "live" &&
        app.connect.kind === "composio" &&
        app.connect.toolkit === toolkit,
    );
    expect(entry).toMatchObject({ note: expect.stringMatching(/^(Google|Microsoft) will ask /) });
  });
});

test("every other app keeps Composio's own permissions", () => {
  expect(appAccess("slack")).toBeUndefined();
  expect(appAccess("constructor")).toBeUndefined();
});
