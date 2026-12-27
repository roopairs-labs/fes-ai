import type { IntegrationEntry } from "./types";

/* Every connector FES AI offers. To add one, add an entry here.
   tests/integrationRegistry.test.ts fails if an entry is incomplete or listed
   twice, and screens show entries in this order.

   An app is "live", with a Connect button, only after someone has signed in to
   it from FES AI and used it. Until then it is "coming-soon". The ones that
   were live before that rule (December 27, 2026) stay live.

   The Composio apps were picked for food equipment service businesses: mail
   and calendar for dispatch, sheets and drive for price lists and manuals,
   accounting, CRM, and texting.

   Listings an admin approves in the console are not here. They live in the
   `integrations` table. */

const GOOGLE = {
  from: "composio",
  why: "Google's own MCP servers need a sign-in app of ours that Google has reviewed.",
} as const;

export const INTEGRATIONS: readonly IntegrationEntry[] = [
  {
    id: "gmail",
    name: "Gmail",
    description: "Search, read and send email.",
    category: "Email and calendar",
    logo: { kind: "composio" },
    source: GOOGLE,
    status: "live",
    connect: { kind: "composio", toolkit: "gmail" },
  },
  {
    id: "googlecalendar",
    name: "Google Calendar",
    description: "Check your calendar and add events.",
    category: "Email and calendar",
    logo: { kind: "composio" },
    source: GOOGLE,
    status: "live",
    connect: { kind: "composio", toolkit: "googlecalendar" },
  },
  {
    id: "googlesheets",
    name: "Google Sheets",
    description: "Read and update spreadsheets.",
    category: "Files",
    logo: { kind: "composio" },
    source: GOOGLE,
    status: "live",
    connect: { kind: "composio", toolkit: "googlesheets" },
  },
  {
    id: "googledrive",
    name: "Google Drive",
    description: "Find, read and organize files.",
    category: "Files",
    logo: { kind: "composio" },
    source: GOOGLE,
    status: "live",
    connect: { kind: "composio", toolkit: "googledrive" },
  },
  {
    id: "outlook",
    name: "Outlook",
    description: "Search, read and send email, and manage your calendar.",
    category: "Email and calendar",
    logo: { kind: "composio" },
    source: { from: "composio", why: "Microsoft's own MCP server is billed by use." },
    status: "live",
    connect: { kind: "composio", toolkit: "outlook" },
  },
  {
    id: "slack",
    name: "Slack",
    description: "Read channels and send messages.",
    category: "Messaging",
    logo: { kind: "composio" },
    source: {
      from: "composio",
      why: "Slack's own MCP server is only open to apps in its Marketplace.",
    },
    status: "live",
    connect: { kind: "composio", toolkit: "slack" },
  },
  {
    id: "quickbooks",
    name: "QuickBooks",
    description: "Work with customers, invoices, bills and payments.",
    category: "Accounting",
    logo: { kind: "composio" },
    source: {
      from: "composio",
      why: "Intuit's own MCP server runs on the user's computer, not on the web.",
    },
    status: "live",
    connect: { kind: "composio", toolkit: "quickbooks" },
  },
  {
    id: "hubspot",
    name: "HubSpot",
    description: "Work with contacts, companies, deals and tickets.",
    category: "CRM",
    logo: { kind: "composio" },
    source: {
      from: "composio",
      why: "HubSpot's own MCP server needs a connector registered with HubSpot.",
    },
    status: "live",
    connect: { kind: "composio", toolkit: "hubspot" },
  },
  {
    id: "salesforce",
    name: "Salesforce",
    description: "Work with accounts, contacts, leads and opportunities.",
    category: "CRM",
    logo: { kind: "composio" },
    source: {
      from: "composio",
      why: "Salesforce's own MCP server needs each customer's admin to register us and pay by use.",
    },
    status: "live",
    connect: { kind: "composio", toolkit: "salesforce" },
  },
  {
    id: "notion",
    name: "Notion",
    description: "Search, read and edit pages and databases.",
    category: "Files",
    logo: { kind: "composio" },
    source: {
      from: "composio",
      why: "Notion's own MCP server is open to any app, but nobody has signed in to it yet.",
    },
    status: "live",
    connect: { kind: "composio", toolkit: "notion" },
  },
  {
    id: "airtable",
    name: "Airtable",
    description: "Read and update bases, tables and records.",
    category: "Files",
    logo: { kind: "composio" },
    source: {
      from: "composio",
      why: "Airtable's own MCP server is open to any app, but nobody has signed in to it yet.",
    },
    status: "live",
    connect: { kind: "composio", toolkit: "airtable" },
  },
  {
    id: "twilio",
    name: "Twilio",
    description: "Send text messages and look up past ones.",
    category: "Messaging",
    logo: { kind: "composio" },
    source: { from: "composio", why: "Twilio's own MCP server only searches its documentation." },
    status: "live",
    connect: { kind: "composio", toolkit: "twilio" },
  },
  {
    id: "maintainx",
    name: "MaintainX",
    description: "Read work orders, requests, assets, parts and PMs.",
    category: "CMMS and facility",
    logo: { kind: "icon", icon: "clipboard" },
    source: { from: "vendor", why: "MaintainX runs its own MCP server, open to any app." },
    status: "live",
    connect: { kind: "oauth", url: "https://mcp.maintainx.com/mcp" },
    note: "Read only. Needs a MaintainX plan with MaintainX Assist.",
  },
  {
    id: "fmx",
    name: "FMX",
    description: "Look up work requests, equipment, inventory and PMs.",
    category: "CMMS and facility",
    logo: { kind: "icon", icon: "clipboard" },
    source: { from: "vendor", why: "FMX runs its own MCP server, open to any app." },
    status: "live",
    connect: { kind: "oauth", url: "https://mcp.iris.gofmx.com/mcp/tools/mcp" },
    note: "Early access. Ask your FMX account owner if it is on for you.",
  },
  {
    id: "limble",
    name: "Limble",
    description: "Look up tasks, work orders, assets, parts and vendors.",
    category: "CMMS and facility",
    logo: { kind: "icon", icon: "tool" },
    source: {
      from: "vendor",
      why: "Limble runs its own MCP server, and the customer makes the keys.",
    },
    status: "live",
    connect: {
      kind: "headers",
      url: "https://mcp.limblecmms.com/mcp",
      fields: [
        { key: "Limble-Client-ID", label: "Client ID" },
        { key: "Limble-Client-Secret", label: "Client Secret" },
      ],
    },
    note: "Paste the Client ID and Client Secret of a Limble API key (a Limble Super User creates these).",
  },
  {
    id: "ecotrak",
    name: "Ecotrak",
    description: "Find assets, try troubleshooting steps, create work orders.",
    category: "CMMS and facility",
    logo: { kind: "icon", icon: "tool" },
    source: {
      from: "vendor",
      why: "Ecotrak runs its own MCP server, but hasn't approved our sign-in address.",
    },
    status: "coming-soon",
  },
  {
    id: "servicechannel",
    name: "ServiceChannel",
    description: "Find and create work orders, notes and status.",
    category: "CMMS and facility",
    logo: { kind: "icon", icon: "building" },
    source: { from: "ours", why: "ServiceChannel has no MCP server and isn't in Composio." },
    status: "coming-soon",
  },
  {
    id: "square",
    name: "Square",
    description: "Locations, team, orders and catalog.",
    category: "POS",
    logo: { kind: "icon", icon: "receipt" },
    source: {
      from: "composio",
      why: "Square's own MCP server hasn't approved our sign-in address.",
    },
    status: "coming-soon",
  },
  {
    id: "upkeep",
    name: "UpKeep",
    description: "Work orders, assets and parts.",
    category: "CMMS and facility",
    logo: { kind: "icon", icon: "clipboard" },
    source: { from: "ours", why: "UpKeep has no MCP server and isn't in Composio." },
    status: "coming-soon",
  },
  {
    id: "toast",
    name: "Toast",
    description: "Locations, hours, sales and who is on shift.",
    category: "POS",
    logo: { kind: "icon", icon: "receipt" },
    source: { from: "ours", why: "Toast has no MCP server and isn't in Composio." },
    status: "coming-soon",
  },
];
