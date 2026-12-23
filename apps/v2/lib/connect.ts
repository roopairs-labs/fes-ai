/* What /connect tells a restaurant owner: how to add the FES Directory to the
   ChatGPT or Claude they already pay for. The steps follow each app's own
   menu names, checked by hand on Dec 23, 2026. */

/** The public, read-only MCP server for the FES Directory. No sign-in. */
export const FES_MCP_URL = "https://fes.directory/mcp/fes";

export const FES_CONNECTOR_NAME = "FES Directory";

export type ConnectApp = {
  id: "claude" | "chatgpt";
  name: string;
  steps: string[];
  note: string;
};

export const CONNECT_APPS: ConnectApp[] = [
  {
    id: "claude",
    name: "Claude",
    steps: [
      "Open claude.ai and go to Settings, then Connectors.",
      "Choose Add custom connector.",
      "Paste the address above and press Continue.",
      `Keep the name ${FES_CONNECTOR_NAME} and the sign-in method No sign-in, then press Add.`,
      `In a new chat, open the + menu, then Connectors, and make sure ${FES_CONNECTOR_NAME} is on.`,
    ],
    note: "Custom connectors depend on your Claude plan. On a Team or Enterprise plan, an admin may need to add it first.",
  },
  {
    id: "chatgpt",
    name: "ChatGPT",
    steps: [
      "Open chatgpt.com and go to Settings, then Plugins (some accounts call it Apps or Connectors).",
      "Open the directory, choose Add, then Add custom MCP server. If you don't see it, turn on Developer mode under Advanced settings.",
      `Name it ${FES_CONNECTOR_NAME} and paste the address above as the Server URL.`,
      "Set Authentication to No authentication, tick I understand, then create it and press Connect.",
      `In a new chat, open the + menu and pick ${FES_CONNECTOR_NAME}, or type its name.`,
    ],
    note: "Custom MCP servers depend on your ChatGPT plan. On a Business or Enterprise plan, an admin may need to allow them.",
  },
];

export const CONNECT_CAPABILITIES: string[] = [
  "Find Service Companies near a ZIP code or city",
  "See who services or sells a brand, like Hobart or True",
  "Check whether a company lists your area as covered",
  "Pull up a company's public listing: locations, hours, phone and brands",
  "Find manufacturers, reps, dealers and parts suppliers",
  "Compare a few companies side by side",
];

export const CONNECT_EXAMPLES: string[] = [
  "Who repairs Hobart dishwashers near 94538?",
  "Which Service Companies near Fresno, CA work on True refrigeration?",
  "Who is the manufacturer rep for Vulcan in Northern California?",
];
