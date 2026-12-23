# Manufacturer locator terms check, 2026-12-23

Rule used: a locator is OK when its terms do not prohibit automated access or reuse of the locator data and robots.txt allows the path. A ban on scraping, robots or automated means, or on reproducing or republishing the site's material, means not allowed. Parts retailers are never a source. Robots files were read with the FES AI User-Agent on 2026-12-23.

## Verdicts

| Brand | Verdict | Reason | Source id |
|---|---|---|---|
| Hobart | not allowed | ITW FEG Terms of Use ban republishing or storing site material without written consent | `hobart` (blocked) |
| Alto-Shaam | allowed | No website terms; the Terms & Conditions page holds only sales and purchase terms; robots allows `/en-US/RsdListing/GetData` | `alto-shaam` (on) |
| Hoshizaki | not allowed | Website Terms of Use ban reproducing or republishing content, including data compilations | `hoshizaki` (blocked) |
| Pitco | allowed | No website terms on pitco.com or middleby.com; Bullseye robots allows `/local/`, API hosts have no robots.txt | `pitco` (on) |
| Manitowoc Ice | unclear, not built | "Terms of use" link is app terms; legal link goes to Pentair, whose website terms ban robots; locator is an ASP.NET postback | none |
| Scotsman | not allowed | Welbilt Terms of Use ban robots and republishing | `scotsman` (blocked) |
| Vulcan | not allowed | Named in ITW FEG Terms of Use | `vulcan` (blocked) |
| Rational | allowed | `Allow: /`; only an imprint and sales GTC, no website terms | `rational` (on) |
| Frymaster | not allowed | Welbilt Terms of Use ban robots and republishing | `frymaster` (blocked) |
| Garland | not allowed | Welbilt Terms of Use ban robots and republishing | `garland` (blocked) |
| Traulsen | not allowed | Named in ITW FEG Terms of Use | `traulsen` (blocked) |
| Jackson | allowed | Robots blocks only `/wp-admin/`; site links purchase terms, sale terms and privacy only | `jackson` (on) |
| Cleveland | not allowed | Cleveland Range Terms of Use (Welbilt text) ban robots and republishing | `cleveland` (blocked) |
| Southbend | allowed | No website terms on southbendnc.com or middleby.com; Bullseye robots allows `/pages/` | `southbend` (on) |
| Henny Penny | not allowed | robots.txt `User-agent: *` `Disallow: /` | `henny-penny` (blocked) |
| Ice-O-Matic | allowed | Only purchase-order terms and a privacy policy; widget host robots.txt is 403 (no rules) | `ice-o-matic` (on) |
| Delfield | not allowed | Welbilt Terms of Use ban robots and republishing | `delfield` (blocked) |
| Beverage-Air | not allowed | Welbilt Terms of Use ban robots and republishing | `beverage-air` (blocked) |
| Continental | allowed, not built | No terms beyond privacy and robots `Disallow:` (empty), but the locator is one PDF per state with no coordinates | none |

## Evidence

### Hobart, Vulcan, Traulsen (ITW Food Equipment Group)

- Legal page: https://www.hobartcorp.com/hobart-notices-and-policies links the ITW FEG Terms of Use.
- Terms: https://www.itwfoodequipment.com/notices-and-policies/terms-use names www.hobartcorp.com, www.traulsen.com and www.vulcanequipment.com. Quotes: "You may access and use the website only in connection with your use of ITWFEG's products and services." and "You may not copy, modify, create derivative works of, publicly display or perform, republish, store, transmit or distribute any of the material on this site without the prior written consent of ITWFEG".
- Robots: https://www.hobartcorp.com/robots.txt allows `/locations` and `/api/` (Drupal defaults only).

### Hoshizaki

- Terms: https://www.hoshizakiamerica.com/accessibility-statement/ (the footer "Terms of Use" link). Quotes: the content includes "data compilations"; "You are strictly prohibited from reproducing, republishing, copying, transmitting, distributing in any form, or by any means, any other than the following purposes: You may print or download to a local hard disk extracts for your personal and non-commercial use only."
- Robots: https://www.hoshizakiamerica.com/robots.txt `Disallow:` (empty), Crawl-delay 10. The portal host halocatorprod.powerappsportals.com has no robots.txt (404).

### Alto-Shaam

- Terms: https://www.alto-shaam.com/en/terms-and-conditions lists only "Terms and Conditions of Sale" and "Terms and Conditions of Purchase" PDFs. The sales PDF has no website clause. Privacy policy: https://www.alto-shaam.com/en/privacy-policy, no automation clause.
- Robots: https://www.alto-shaam.com/robots.txt disallows only `/admin`, `/*/my-account/` and `/*/search`.

### Pitco and Southbend (Middleby, hosted on Bullseye)

- pitco.com and southbendnc.com footers link no terms; https://www.middleby.com/ links only a privacy policy.
- Bullseye terms: https://www.bullseyelocations.com/register/terms is a customer subscription agreement with no scraping clause.
- Robots: https://southbendnc.bullseyelocations.com/robots.txt and https://carter-hoffmann.bullseyelocations.com/robots.txt: `Disallow: /` then `Allow: /local/`, `Allow: /pages/`. ws. and wswrapper.bullseyelocations.com robots.txt: 404.
- Southbend's page (https://southbendnc.com/service-and-parts/) links https://carter-hoffmann.bullseyelocations.com/pages/SouthbendCrownServiceAgents, which Southbend shares with Crown. The connector keeps only rows in the "Southbend Service Agents" category.

### Rational

- Footer legal links: https://www.rational-online.com/en_us/imprint/ (company details, no use terms) and https://www.rational-online.com/en_us/general-terms/ (a sales GTC PDF that applies "to all orders placed with us").
- Robots: https://www.rational-online.com/robots.txt `User-agent: *` `Allow: /`.
- Data: the Service Partner page loads https://www.rational-online.com/en_us/system/servicepartnerjson.json (1,553 partners worldwide, 242 in the US on 2026-12-23).

### Ice-O-Matic

- Footer links https://iceomatic.com/terms-conditions/ (purchase-order terms for suppliers) and https://iceomatic.com/privacy-policy/. Neither has an automation or reuse clause.
- Data: the page embeds a Store Locator Widgets script with `data-uid`; the widget loads `https://cdn.storelocatorwidgets.com/json/<uid>` (663 US stores). That host's robots.txt answers 403, which RFC 9309 treats as no rules. https://www.storelocatorwidgets.com/robots.txt disallows only `/admin`.

### Jackson

- Footer links "Terms & Conditions of Purchase", "Terms & Conditions of Sale" and a privacy policy only. https://www.jacksonwws.com/terms-conditions/ is supplier purchase terms.
- Robots: https://www.jacksonwws.com/robots.txt disallows `/wp-admin/`, Crawl-delay 10.
- Data: https://www.jacksonwws.com/find-an-agent/ embeds 227 `markers[]` entries; 67 publish no name and are dropped. Jackson is a Hoshizaki company, but jacksonwws.com links no website terms of use, so Hoshizaki's site terms were not applied.

### Welbilt brands (Scotsman, Frymaster, Garland, Cleveland, Delfield, Beverage-Air)

- Terms: https://www.scotsman-ice.com/terms-of-use/, https://www.frymaster.com/terms-of-use, https://www.garland-group.com/terms-of-use, https://www.clevelandrange.com/terms-of-use/, https://www.delfield.com/terms-and-conditions/, https://www.beverage-air.com/terms-of-use. Shared quotes: "Additionally, you agree not to: ... Use any robot, spider or other automatic device, process or means to access the Site for any purpose. Use any manual process to monitor or copy any of the material on the Site." and "You must not reproduce, distribute, modify, create derivative works of, publicly display, publicly perform, republish, download, store or transmit any of the material on our Site."
- Robots allow most paths on these sites; the terms decide.

### Manitowoc Ice

- The footer "Terms of use" link (https://www.manitowocice.com/Special-Pages/Boot) is "PENTAIR MANITOWOC ICE APP TERMS AND CONDITIONS", which govern the mobile app. "Privacy and Legal Notices" links to Pentair. Pentair's website terms (https://www.pentair.com/en-us/legal/terms-of-use.html) say you shall not "use any robot, spider or other automatic device, process or means to access the Site for any purpose, including monitoring or copying any of the material on the Site", but they define the Site as pentair.com.
- The locator (https://www.manitowocice.com/Service/Service-Locator) is an ASP.NET form postback with view state, not a data endpoint. Left unclear and unbuilt.

### Henny Penny

- https://www.hennypenny.com/robots.txt: `User-agent: *` `Disallow: /` (named crawlers such as Googlebot are allowed).

### Continental Refrigerator

- https://continentalrefrigerator.com/robots.txt `Disallow:` (empty); the footer links only a privacy policy.
- https://continentalrefrigerator.com/service-locator/ offers one PDF per state. No coordinates, so rows could not be placed inside a radius without a geocoder. Not built.

## Live check (outside Convex, through the package)

One `client.run(id, { zip: "94122", radiusMiles: 50 })` per enabled source on 2026-12-23, with robots.txt, Crawl-delay and the FES AI User-Agent:

| Source | Status | Rows within 50 mi | Nearest |
|---|---|---|---|
| cfesa | ok | 3 | East Bay Refrigeration, 21.4 mi |
| true-mfg | ok | 9 | Apex Ref. Corp. DBA PELCO, 11.2 mi |
| alto-shaam | ok | 7 (all kinds) | TriMark West - Brisbane, 6.8 mi (dealer) |
| pitco | ok | 2 | P & D Appliance, 9.1 mi |
| southbend | ok | 3 | P & D - Nacps, 8.7 mi |
| rational | ok | 10 | Bon Air Services, Inc., 4.0 mi |
| ice-o-matic | ok | 7 | Engel Refrigeration, 2.5 mi |
| jackson | ok | 1 | P & D Commercial Parts & Service, Inc., 8.7 mi |
