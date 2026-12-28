/* Our own words for common actions in apps connected through Composio, keyed
   on the toolkit and the exact tool. The approval card shows them as they are,
   so each entry has to say what the tool does, and `reads` may only be set on
   one that can't send, change or delete anything. Checked against Composio's
   published tool list (ComposioHQ/composio, docs/public/data/toolkits.json) on
   Dec 27, 2026. Every other tool is described by its name (plainWords.ts). */

type Arguments = Readonly<Record<string, unknown>>;

export type KnownTool = {
  /** What it does. "{app}" is where the app's name goes. */
  says: string | ((args: Arguments) => string);
  /** It can't send, change or delete anything, whatever its arguments. */
  reads?: true;
  /** For one that reads: the fields worth showing, and what to call them. The
   *  others are with the exact call, behind "Show details". */
  shows?: Readonly<Record<string, string>>;
};

const SEARCH = { query: "Search for" } as const;
/** Gmail can open a mailbox other than the account's own ("me"). */
const MAILBOX = { user_id: "Mailbox" } as const;

const isBlank = (value: unknown) => value === undefined || value === null || value === "";
/** Arguments that don't change which emails are read. */
const SAME_EMAILS = new Set(["format", "ids_only", "include_payload", "max_results", "verbose"]);

function readsEmails(args: Arguments): string {
  if (!isBlank(args.query)) return "Search your emails in {app}";
  const latest = Object.entries(args).every(
    ([name, value]) => isBlank(value) || SAME_EMAILS.has(name) || (name === "user_id" && value === "me"),
  );
  return latest ? "Read your latest emails in {app}" : "Read emails in {app}";
}

const KNOWN_TOOLS: Readonly<Record<string, Readonly<Record<string, KnownTool>>>> = {
  gmail: {
    GMAIL_FETCH_EMAILS: { says: readsEmails, reads: true, shows: { ...SEARCH, ...MAILBOX } },
    GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID: { says: "Read an email in {app}", reads: true, shows: MAILBOX },
    GMAIL_FETCH_MESSAGE_BY_THREAD_ID: { says: "Read an email conversation in {app}", reads: true, shows: MAILBOX },
    GMAIL_LIST_THREADS: { says: "Look through your email conversations in {app}", reads: true, shows: { ...SEARCH, ...MAILBOX } },
    GMAIL_GET_ATTACHMENT: { says: "Open an email attachment in {app}", reads: true, shows: MAILBOX },
    GMAIL_SEARCH_PEOPLE: { says: "Look up people in your {app} contacts", reads: true, shows: SEARCH },
    GMAIL_SEND_EMAIL: { says: "Send an email from {app}" },
    GMAIL_REPLY_TO_THREAD: { says: "Send a reply from {app}" },
    GMAIL_FORWARD_MESSAGE: { says: "Forward an email from {app}" },
    GMAIL_SEND_DRAFT: { says: "Send a saved draft from {app}" },
    GMAIL_CREATE_EMAIL_DRAFT: { says: "Save an email draft in {app}" },
    GMAIL_MOVE_TO_TRASH: { says: "Move an email to the trash in {app}" },
    GMAIL_DELETE_MESSAGE: { says: "Delete an email for good in {app}" },
    GMAIL_BATCH_DELETE_MESSAGES: { says: "Delete emails for good in {app}" },
  },
  outlook: {
    OUTLOOK_LIST_MESSAGES: { says: "Read emails in {app}", reads: true, shows: { search: "Search for" } },
    OUTLOOK_SEARCH_MESSAGES: { says: "Search your emails in {app}", reads: true, shows: SEARCH },
    OUTLOOK_GET_MESSAGE: { says: "Read an email in {app}", reads: true },
    OUTLOOK_LIST_EVENTS: { says: "Read your calendar in {app}", reads: true },
    OUTLOOK_GET_CALENDAR_VIEW: { says: "Read your calendar in {app}", reads: true },
    OUTLOOK_SEND_EMAIL: { says: "Send an email from {app}" },
    OUTLOOK_REPLY_EMAIL: { says: "Send a reply from {app}" },
    OUTLOOK_SEND_DRAFT: { says: "Send a saved draft from {app}" },
    OUTLOOK_CREATE_DRAFT: { says: "Save an email draft in {app}" },
    OUTLOOK_DELETE_MESSAGE: { says: "Delete an email for good in {app}" },
    OUTLOOK_CALENDAR_CREATE_EVENT: { says: "Add an event in {app}" },
  },
  googlecalendar: {
    GOOGLECALENDAR_EVENTS_LIST: { says: "Read your events in {app}", reads: true, shows: { q: "Search for" } },
    GOOGLECALENDAR_FIND_EVENT: { says: "Look for events in {app}", reads: true, shows: SEARCH },
    GOOGLECALENDAR_FIND_FREE_SLOTS: { says: "Look for free time in {app}", reads: true },
    GOOGLECALENDAR_LIST_CALENDARS: { says: "Read your list of calendars in {app}", reads: true },
    GOOGLECALENDAR_CREATE_EVENT: { says: "Add an event in {app}" },
    GOOGLECALENDAR_DELETE_EVENT: { says: "Delete an event in {app}" },
  },
  googledrive: {
    GOOGLEDRIVE_FIND_FILE: { says: "Look for files in {app}", reads: true },
    GOOGLEDRIVE_DOWNLOAD_FILE: { says: "Open a file in {app}", reads: true },
    GOOGLEDRIVE_TRASH_FILE: { says: "Move a file to the trash in {app}" },
  },
  googlesheets: {
    GOOGLESHEETS_SEARCH_SPREADSHEETS: { says: "Look for spreadsheets in {app}", reads: true, shows: SEARCH },
    GOOGLESHEETS_GET_SHEET_NAMES: { says: "Read the names of the tabs in a spreadsheet in {app}", reads: true },
    GOOGLESHEETS_BATCH_GET: { says: "Read a spreadsheet in {app}", reads: true },
    GOOGLESHEETS_VALUES_GET: { says: "Read a spreadsheet in {app}", reads: true },
    GOOGLESHEETS_VALUES_UPDATE: { says: "Change cells in a spreadsheet in {app}" },
    GOOGLESHEETS_SPREADSHEETS_VALUES_APPEND: { says: "Add rows to a spreadsheet in {app}" },
  },
  slack: {
    SLACK_FETCH_CONVERSATION_HISTORY: { says: "Read messages in {app}", reads: true, shows: { channel: "Channel" } },
    SLACK_SEARCH_MESSAGES: { says: "Search messages in {app}", reads: true, shows: SEARCH },
    SLACK_FIND_CHANNELS: { says: "Look for channels in {app}", reads: true, shows: SEARCH },
    SLACK_LIST_ALL_CHANNELS: { says: "Read the list of channels in {app}", reads: true },
    SLACK_SEND_MESSAGE: { says: "Send a message in {app}" },
  },
};

const REST = new Map(
  Object.values(KNOWN_TOOLS).flatMap((tools) =>
    Object.entries(tools).flatMap(([tool, { reads, shows }]) => (reads ? [[tool, shows ?? {}] as const] : [])),
  ),
);

/** Our words for a tool, or undefined when it has none. `preset` is the
 *  Composio toolkit of the server the call goes to, never what a server says
 *  about itself. */
export function knownTool(preset: string | undefined, tool: string): KnownTool | undefined {
  const toolkit = preset?.trim().toLowerCase();
  if (!toolkit || !Object.hasOwn(KNOWN_TOOLS, toolkit)) return undefined;
  const tools = KNOWN_TOOLS[toolkit]!;
  return Object.hasOwn(tools, tool) ? tools[tool] : undefined;
}

/** The fields to show for a tool the card already knows only reads. */
export function fieldsOfRead(tool: string): Readonly<Record<string, string>> {
  return REST.get(tool) ?? {};
}
