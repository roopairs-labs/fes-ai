// What we ask Google and Microsoft for, and the tools that needs. Everything
// else in Composio keeps Composio's own default permissions and all its tools.
//
// Two rules hold these lists together:
//
// - Every permission is one Composio asks for by default. Google approves each
//   one separately for each app, so a narrower one that isn't among Composio's
//   (gmail.modify, drive.readonly) shows people "This app is blocked"
//   (https://docs.composio.dev/docs/authentication/controlling-scopes#google-scope-approvals,
//   https://github.com/ComposioHQ/composio/issues/3281). Those need a Google
//   app of our own.
// - Every tool works with the permissions listed next to it, and none deletes
//   mail or files for good.
//
// The defaults and the tools are on docs.composio.dev/toolkits/<toolkit>, read
// on December 27, 2026 (version 20261216_01 for Gmail). The card's `note` in
// integrationRegistry/entries.ts says what people are asked, so change both.

export type AppAccess = {
  scopes: readonly string[];
  tools: readonly string[];
};

const GOOGLE = "https://www.googleapis.com/auth";
/** Whose account it is, for the name on the card. */
const GOOGLE_EMAIL = `${GOOGLE}/userinfo.email`;

const APP_ACCESS: Readonly<Record<string, AppAccess>> = {
  // Left out: contacts, other contacts, birthday, addresses, phone numbers,
  // language and profile.
  gmail: {
    scopes: ["https://mail.google.com/", GOOGLE_EMAIL],
    tools: [
      "GMAIL_FETCH_EMAILS",
      "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID",
      "GMAIL_FETCH_MESSAGE_BY_THREAD_ID",
      "GMAIL_LIST_THREADS",
      "GMAIL_GET_ATTACHMENT",
      "GMAIL_GET_PROFILE",
      "GMAIL_SEND_EMAIL",
      "GMAIL_REPLY_TO_THREAD",
      "GMAIL_FORWARD_MESSAGE",
      "GMAIL_CREATE_EMAIL_DRAFT",
      "GMAIL_UPDATE_DRAFT",
      "GMAIL_LIST_DRAFTS",
      "GMAIL_GET_DRAFT",
      "GMAIL_SEND_DRAFT",
      "GMAIL_LIST_LABELS",
      "GMAIL_CREATE_LABEL",
      "GMAIL_ADD_LABEL_TO_EMAIL",
      "GMAIL_MODIFY_THREAD_LABELS",
      "GMAIL_BATCH_MODIFY_MESSAGES",
      "GMAIL_MOVE_TO_TRASH",
      "GMAIL_MOVE_THREAD_TO_TRASH",
      "GMAIL_UNTRASH_MESSAGE",
      "GMAIL_UNTRASH_THREAD",
    ],
  },
  // Left out: full control of the calendars themselves. Listing calendars and
  // looking up free time need it.
  googlecalendar: {
    scopes: [`${GOOGLE}/calendar.events`],
    tools: [
      "GOOGLECALENDAR_GET_CURRENT_DATE_TIME",
      "GOOGLECALENDAR_FIND_EVENT",
      "GOOGLECALENDAR_EVENTS_LIST",
      "GOOGLECALENDAR_EVENTS_GET",
      "GOOGLECALENDAR_EVENTS_INSTANCES",
      "GOOGLECALENDAR_CREATE_EVENT",
      "GOOGLECALENDAR_QUICK_ADD",
      "GOOGLECALENDAR_PATCH_EVENT",
      "GOOGLECALENDAR_UPDATE_EVENT",
      "GOOGLECALENDAR_REMOVE_ATTENDEE",
      "GOOGLECALENDAR_EVENTS_MOVE",
      "GOOGLECALENDAR_DELETE_EVENT",
    ],
  },
  // Left out: all of Drive. Finding a spreadsheet by name, exporting one and
  // moving one between folders need it.
  googlesheets: {
    scopes: [`${GOOGLE}/spreadsheets`, GOOGLE_EMAIL],
    tools: [
      "GOOGLESHEETS_CREATE_GOOGLE_SHEET1",
      "GOOGLESHEETS_GET_SPREADSHEET_INFO",
      "GOOGLESHEETS_GET_SHEET_NAMES",
      "GOOGLESHEETS_VALUES_GET",
      "GOOGLESHEETS_BATCH_GET",
      "GOOGLESHEETS_LOOKUP_SPREADSHEET_ROW",
      "GOOGLESHEETS_AGGREGATE_COLUMN_DATA",
      "GOOGLESHEETS_VALUES_UPDATE",
      "GOOGLESHEETS_UPDATE_VALUES_BATCH",
      "GOOGLESHEETS_SPREADSHEETS_VALUES_APPEND",
      "GOOGLESHEETS_UPSERT_ROWS",
      "GOOGLESHEETS_CLEAR_VALUES",
      "GOOGLESHEETS_FIND_REPLACE",
      "GOOGLESHEETS_SORT_RANGE",
      "GOOGLESHEETS_FORMAT_CELL",
      "GOOGLESHEETS_ADD_SHEET",
      "GOOGLESHEETS_UPDATE_SHEET_PROPERTIES",
      "GOOGLESHEETS_UPDATE_SPREADSHEET_PROPERTIES",
      "GOOGLESHEETS_SPREADSHEETS_SHEETS_COPY_TO",
      "GOOGLESHEETS_DELETE_SHEET",
      "GOOGLESHEETS_INSERT_DIMENSION",
      "GOOGLESHEETS_DELETE_DIMENSION",
      "GOOGLESHEETS_UPDATE_DIMENSION_PROPERTIES",
      "GOOGLESHEETS_AUTO_RESIZE_DIMENSIONS",
      "GOOGLESHEETS_SET_BASIC_FILTER",
      "GOOGLESHEETS_CLEAR_BASIC_FILTER",
      "GOOGLESHEETS_GET_DATA_VALIDATION_RULES",
      "GOOGLESHEETS_SET_DATA_VALIDATION_RULE",
      "GOOGLESHEETS_GET_CONDITIONAL_FORMAT_RULES",
      "GOOGLESHEETS_MUTATE_CONDITIONAL_FORMAT_RULES",
      "GOOGLESHEETS_LIST_CHARTS",
      "GOOGLESHEETS_CREATE_CHART",
      "GOOGLESHEETS_UPDATE_CHART",
      "GOOGLESHEETS_DELETE_CHART",
    ],
  },
  // Nothing smaller finds and reads files that are already there.
  googledrive: {
    scopes: [`${GOOGLE}/drive`, GOOGLE_EMAIL],
    tools: [
      "GOOGLEDRIVE_FIND_FILE",
      "GOOGLEDRIVE_FIND_FOLDER",
      "GOOGLEDRIVE_LIST_SHARED_DRIVES",
      "GOOGLEDRIVE_GET_ABOUT",
      "GOOGLEDRIVE_GET_FILE_METADATA",
      "GOOGLEDRIVE_DOWNLOAD_FILE",
      "GOOGLEDRIVE_EXPORT_GOOGLE_WORKSPACE_FILE",
      "GOOGLEDRIVE_CREATE_FILE",
      "GOOGLEDRIVE_CREATE_FILE_FROM_TEXT",
      "GOOGLEDRIVE_CREATE_FOLDER",
      "GOOGLEDRIVE_UPLOAD_FILE",
      "GOOGLEDRIVE_UPLOAD_FROM_URL",
      "GOOGLEDRIVE_EDIT_FILE",
      "GOOGLEDRIVE_UPLOAD_UPDATE_FILE",
      "GOOGLEDRIVE_COPY_FILE_ADVANCED",
      "GOOGLEDRIVE_MOVE_FILE",
      "GOOGLEDRIVE_UPDATE_FILE_METADATA_PATCH",
      "GOOGLEDRIVE_CREATE_SHORTCUT_TO_FILE",
      "GOOGLEDRIVE_TRASH_FILE",
      "GOOGLEDRIVE_UNTRASH_FILE",
      "GOOGLEDRIVE_LIST_PERMISSIONS",
      "GOOGLEDRIVE_CREATE_PERMISSION",
      "GOOGLEDRIVE_UPDATE_PERMISSION",
      "GOOGLEDRIVE_LIST_COMMENTS",
      "GOOGLEDRIVE_CREATE_COMMENT",
      "GOOGLEDRIVE_CREATE_REPLY",
      "GOOGLEDRIVE_LIST_REVISIONS",
    ],
  },
  // Left out: contacts, Teams chat, mailbox settings, other people's calendars
  // and changing mail, which drafts, moving and deleting need.
  outlook: {
    scopes: ["Mail.Read", "Mail.Send", "Calendars.ReadWrite", "User.Read", "offline_access"],
    tools: [
      "OUTLOOK_SEARCH_MESSAGES",
      "OUTLOOK_LIST_MESSAGES",
      "OUTLOOK_QUERY_EMAILS",
      "OUTLOOK_GET_MESSAGE",
      "OUTLOOK_LIST_MAIL_FOLDERS",
      "OUTLOOK_LIST_SENT_ITEMS_MESSAGES",
      "OUTLOOK_LIST_OUTLOOK_ATTACHMENTS",
      "OUTLOOK_DOWNLOAD_OUTLOOK_ATTACHMENT",
      "OUTLOOK_SEND_EMAIL",
      "OUTLOOK_REPLY_EMAIL",
      "OUTLOOK_REPLY_ALL",
      "OUTLOOK_FORWARD_MESSAGE",
      "OUTLOOK_GET_PROFILE",
      "OUTLOOK_LIST_CALENDARS",
      "OUTLOOK_GET_CALENDAR_VIEW",
      "OUTLOOK_LIST_EVENTS",
      "OUTLOOK_GET_EVENT",
      "OUTLOOK_GET_SCHEDULE",
      "OUTLOOK_CALENDAR_CREATE_EVENT",
      "OUTLOOK_UPDATE_CALENDAR_EVENT",
      "OUTLOOK_DELETE_CALENDAR_EVENT",
      "OUTLOOK_CANCEL_EVENT",
      "OUTLOOK_ACCEPT_EVENT",
      "OUTLOOK_DECLINE_EVENT",
    ],
  },
};

/** What we ask for and offer in this app, or undefined for one that keeps
 *  Composio's defaults. */
export function appAccess(toolkit: string): AppAccess | undefined {
  return Object.hasOwn(APP_ACCESS, toolkit) ? APP_ACCESS[toolkit] : undefined;
}

/** Permissions the way Composio takes and we store them. */
export const scopeList = (access: AppAccess): string => access.scopes.join(",");
