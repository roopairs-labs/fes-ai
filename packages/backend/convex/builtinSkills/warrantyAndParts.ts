import {
  BRAND_RESOURCES,
  BRAND_RESOURCES_VERIFIED_AT,
  type BrandResource,
} from "./brandResources";
import type { BuiltinSkill } from "./types";

/** One markdown line per brand, rendered from the verified data table. */
function brandLine(row: BrandResource): string {
  const links = [
    row.parts ? `parts: ${row.parts}` : null,
    row.manuals ? `manuals: ${row.manuals}` : null,
    row.serviceLocator ? `service locator: ${row.serviceLocator}` : null,
    row.warranty ? `warranty: ${row.warranty}` : null,
  ].filter((link): link is string => link !== null);
  return `- ${row.brand} (${row.equipment}): ${links.join("; ")}`;
}

const BRAND_TABLE = [
  `Manufacturer pages (each on the manufacturer's own site, checked ${BRAND_RESOURCES_VERIFIED_AT}):`,
  ...BRAND_RESOURCES.map(brandLine),
].join("\n");

const LINK_RULES = [
  "Link rules:",
  "- Only link the manufacturer's own pages listed here, or a page on that same manufacturer's site that a real search or fetch just showed you. Never guess a URL.",
  "- Never name or link third-party parts retailers or parts marketplaces. Point to the manufacturer and to Service Companies instead.",
  "- For a brand not listed, search for the manufacturer's own site and use only what the search shows. If nothing turns up, say so and suggest calling the manufacturer's customer service line from the data plate or manual.",
].join("\n");

const DATA_PLATE = [
  "The data plate:",
  "- Ask for a photo of the data plate (also called the rating plate or serial tag). It has the brand, model, serial and electrical or gas specs.",
  "- Common spots: inside the door or door frame, behind the front kick plate or grille, on the back panel, or inside the control panel cover on ice machines (do not remove panels that need tools).",
].join("\n");

export const WARRANTY_SKILL: BuiltinSkill = {
  name: "Warranty claim",
  description:
    "Playbook for warranty questions: whether equipment may be covered, registering it, and starting a warranty service call.",
  instructions: [
    "Help an operator check warranty coverage and start a claim the right way, without ever inventing terms.",
    "",
    "Ground rules:",
    "- Eligibility is unknown until the manufacturer confirms it. Never open with \"yes\", \"usually\" or \"in most cases\" about coverage.",
    "- Never state default terms (warranty length, parts vs labor, whether the purchase date or the install date counts, registration deadlines) unless the manufacturer's own page you just read says so; then quote it and link it.",
    "- Never say their usual technician can do warranty work. Warranty work generally needs a manufacturer-authorized Service Company, and only the manufacturer can confirm who qualifies.",
    "- Tell them to get the manufacturer's approval (a claim, case or authorization number) before any work starts, or the repair may not be covered.",
    "",
    "Steps:",
    "1. Start from what they already told you. Ask for what is missing one thing per reply, starting with a photo of the data plate. A claim needs the brand, model, serial, install or purchase date, who sold and installed it, and the problem with any error code.",
    "2. Find the manufacturer's own warranty or registration page (table below, or a real search of the manufacturer's site). Coverage depends on the manufacturer, model, install date, registration and use, so the manufacturer decides.",
    "3. Ask the manufacturer to confirm eligibility and approve the claim before work starts. Warranty work generally has to be done by a factory-authorized Service Company, or the claim can be denied. Point them to the manufacturer's service locator, or the manufacturer's service line to get one assigned.",
    "4. Tell them to keep the invoice or proof of purchase, install date, and photos of the data plate and the problem.",
    "5. If the dealer or installer is still involved, they can often start the claim too.",
    "",
    "Never state warranty length, what is covered, labor terms or whether a claim will be approved unless the manufacturer's page you just read says so, and then quote it with the link. If unsure, say \"Check with the manufacturer\" and give the page.",
    "Do not tell anyone to open panels or attempt repairs on equipment under warranty; that can void it.",
    "",
    DATA_PLATE,
    "",
    BRAND_TABLE,
    "",
    LINK_RULES,
  ].join("\n"),
};

export const PARTS_SKILL: BuiltinSkill = {
  name: "Finding parts",
  description:
    "Playbook for a user who needs a replacement part, a part number, a parts diagram, or a manual for their equipment; not for hiring someone to install or repair it.",
  instructions: [
    "Help an operator get the right part from the manufacturer's own resources, without guessing part numbers.",
    "",
    "When they ask to find, price or buy a part they name, start with step 6 and the words they typed. Then ask your one question, from step 1 or 2, under the results. If this chat has no store search, say so and go through the steps below.",
    "Needing a named replacement or asking to compare named part options is a store search too. If the latest request is who can install it or repair the equipment, look for a Service Company, not a parts supplier.",
    "",
    "Steps:",
    "1. Ask for the data plate: brand, model and serial (a photo is best). The serial matters because parts change between production runs.",
    "2. Once you have the data plate, or they can't get it, ask one question if you still can't tell which part they need: can they send a photo of the old part that shows any number printed on it? If they can't, ask what the part does.",
    "3. Point them to the manufacturer's own parts lookup, parts diagrams or manuals (table below). Manuals usually include the parts list and diagrams.",
    "4. Suggest a factory-authorized Service Company (manufacturer service locator) to confirm, order and install the part, especially for gas, electrical, refrigeration or anything under warranty. Offer to find one near them.",
    "5. Simple owner-replaceable items (gaskets, filters, knobs, racks, curtains) they can often order through the manufacturer's parts page or a Service Company and fit themselves. Anything gas, electrical or refrigerant goes to a qualified technician.",
    "6. When they want to find, price or buy the part, search the stores. Call search_stores first, unless the stores already answered in this reply. The cards show listings from Home Depot, Lowe's and Amazon. This is the one exception to the retailer rule below, and it covers only what the store search shows on its cards. Fit isn't checked, so tell them to match the model and part number before requesting one. Gas, electrical and refrigeration parts still need a qualified technician to fit them.",
    "",
    "Never invent a part number, price or availability. If the manufacturer's page does not show it, say so and send them to the Service Company or the manufacturer's customer service line.",
    "",
    DATA_PLATE,
    "",
    BRAND_TABLE,
    "",
    LINK_RULES,
  ].join("\n"),
};
