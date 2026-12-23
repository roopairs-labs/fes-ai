# Industry connectors: research and light probe

Date: 2026-12-22. Method: robots.txt and terms read for each site, then one page load and at most one ZIP search (94122) per locator in a browser tab, with the page's own fetch/XHR calls read. No sign-ins, no lead forms, no bulk pulls. Precedent: `fes-app/lib/fes/sources/jackson-wws.ts` (HTML page, `markers[i] = {...}` objects, 10 s crawl delay, `oem_listed_service` label).

Evidence labels: **Seen** = I watched the page make this call or read the embedded data. **Direct** = I called a public endpoint the platform exposes, but the page itself did not call it. **Not probed** = from search results or site navigation only.

Terms labels: **allowed** = robots allows the path and no anti-automation clause was found in the terms I could find. **unclear** = robots allows, but no terms page found or only sales terms found. **forbidden** = terms ban robots or scraping, or robots disallows the path.

## Targets

| # | Target | Data | Access method | Robots / terms | Value to FES AI | Effort |
|---|---|---|---|---|---|---|
| 1 | CFESA member directory (cfesa.com) | 575 service company listings: name, address, lat/lng, phone, email, website | **Direct** JSON: `GET /wp-json/directorist/v1/listings?per_page=&page=` (Directorist plugin) | allowed. robots only blocks /wp-admin; `Content-Signal: ai-input=yes, ai-train=no`. No terms link found | High. Industry-standard service company list, every row geocoded | S |
| 2 | Hobart "Find Service" (hobartcorp.com/locations) | 856 rows: 141 Hobart service and authorized partner locations, 89 parts locations, 675 dealers, 34 corporate offices | **Seen**: full list in `drupalSettings.hobart_contact_us.location_data`; ZIP lookup `GET /api/locations/zipsearch?zip=&format=json` | unclear. robots allows the page; terms URL redirects to a login page | High. Largest OEM-owned service network | S |
| 3 | Alto-Shaam "How to Buy" map | 578 rows: 337 Service Agents, 198 Dealers, 43 Reps | **Seen** in `rsd-listing.js`: `POST /en-US/RsdListing/GetData`, no params, returns all | unclear. robots blocks only /admin, /my-account, /search. Terms page has no anti-automation text | High. Service, dealer and rep in one call | S |
| 4 | Hoshizaki service reps | 1,241 contracted service reps (15 flagged preferred): name, address, lat/lng, phone, email, service type, territory | **Seen**: Power Pages iframe `halocatorprod.powerappsportals.com/ServiceRepLocator/` embeds `const accountData = [...]` | unclear. Main site robots allows with Crawl-delay 10; portal host has no robots. Only sales terms found | High. Ice is a top service category | S |
| 5 | True Manufacturing service locator | Preferred and Ice service companies by lat/lng and radius | **Seen**: WP Store Locator `GET /wp-admin/admin-ajax.php?action=store_search&lat=&lng=&max_results=&search_radius=&distance_unit=mi` | allowed. robots allows all, Crawl-delay 10. Terms page has no anti-automation text | High. True is the top refrigeration brand | S |
| 6 | Pitco ASAP locator (Bullseye Locations) | Pitco service agents by ZIP: name, address, phone, email, URL, hours, category | **Seen**: iframe `southbendnc.bullseyelocations.com/local/PitcoServiceLocator`, calls `GET ws.bullseyelocations.com/RestSearch.svc/DoSearch2?postalCode=&countryId=1&radius=&CategoryLimiterIDs=&InterfaceID=&ClientId=&ApiKey=` (public search key in page config) | unclear. Bullseye terms have no scraping clause; pitco.com has no terms link | Medium-high. Bullseye client 7511 also hosts Southbend; other Middleby brands likely the same | S per brand |
| 7 | Welbilt KitchenCare service locator (Cleveland, Convotherm, Delfield, Dean, Frymaster, Garland, Lincoln, Merco, Merrychef, Multiplex, Servend, US Range) | Factory Authorized Service companies by coordinates and radius, with per-location brand and service/installation authorizations | **Seen**: `POST welbilt.my.site.com/kitchencarelocator/webruntime/api/apex/execute` (Salesforce LWR guest Apex) | **forbidden**. welbilt.com terms: "Use any robot, spider or other automatic device ... to access the Site for any purpose" | Highest per call: 12 brands with authorization detail | S (blocked) |
| 8 | Manitowoc Ice service locator (Pentair) | Authorized service by location, radius, brand, segment | **Not resolved**. Page needs a geocoded place pick; no XHR on load | unclear. robots blocks /search and /Pricebook for named bots only | High. Ice | M |
| 9 | Middleby Advantage "Find Authorized Service" (run by Parts Town) | Up to 5 service companies by ZIP, name and phone only | **Seen**: HTML form `POST /find-authorized-service/search` with `zipCode` and `CSRFToken` | **forbidden**. robots `Disallow: */search$` matches this path. Site is on the Parts Town platform | Medium. Thin data | M |
| 10 | Jackson WWS find-an-agent | 227 authorized service agents | HTML `markers[i]` (already built) | allowed. Crawl-delay 10 | Done | done |
| 11 | Vulcan service and parts locator | Hobart Service plus independent network | **Not probed** deeply. Same ITW Drupal stack as Hobart; page only loaded a Dynamics form on load | unclear | Medium. Likely reuses the Hobart adapter | S |
| 12 | Rational service partner locator | Service partners | **Not found**: no locator link on the en_us home page | robots allows all, including AI bots | Medium | M |
| 13 | Henny Penny service locator | Distributors and service | Not probed | **forbidden**. robots `User-agent: * Disallow: /` | Medium | skip |
| 14 | Frymaster, Garland, Merrychef, Lincoln (brand sites) | Point to KitchenCare | Same as #7 | forbidden (Welbilt terms) | Covered by #7 | skip |
| 15 | Scotsman, Ice-O-Matic (Ali Group) | Service locators | Not probed | Scotsman robots allows; ice-o-matic.com timed out | Medium | M |
| 16 | Duke, Hatco, Globe, Champion, Traulsen, Blodgett | Service and rep locators | Not probed | robots allow (Duke Crawl-delay 10) | Medium. Long tail | S-M each |
| 17 | Parts Town (partstown.com) | Part price, stock, model to parts, manuals, local "Parts in Town" availability | Sitemap of about 1.5M product URLs (Oct 2026 census); search and availability paths blocked by robots | **forbidden**. Terms ban robots, scraping and "systematic or automated data collection" without written consent | Highest for parts | partner only |
| 18 | Heritage Parts | Now redirects to partstown.com | Same as #17 | forbidden | Merged into Parts Town | skip |
| 19 | WebstaurantStore parts | Price and stock | Search and `/api/` blocked in robots | **forbidden**. Terms ban "any robot, spider ... including monitoring or copying" | Medium | skip |
| 20 | AllPoints (allpointsfps.com) | Price and stock | BigCommerce; robots blocks /brands and search.php | **forbidden**. Terms ban data mining, robots, scrapers | Medium. Most open to partner APIs (prior research) | partner only |
| 21 | Hobart Parts (hobartparts.com) | Genuine Hobart parts, price | Dynamics 365 Commerce; robots blocks `/*search?`, Crawl-delay 10 | unclear. Terms page has no anti-automation text | Medium. Product pages only, no search | M |
| 22 | Marcone | Parts, B2B pricing | Customer portal needs login | Terms page is short with no automation clause | Medium. Login-only | L (user login) |
| 23 | Rapids Wholesale | Parts and supplies | rapidsdirect.com did not resolve | unknown | Low | skip |
| 24 | True parts stores (store.truemfg.com, shoptrueoemparts) | True OEM parts and price | Not probed | unclear | Medium | M |
| 25 | NAFEM member directories | Manufacturer members with websites; associate and product directories | HTML list at `nafem.org/membership/active-affiliate-directory/` | unclear. curl gets 403 (bot wall), browser loads fine | High as the canonical brand-to-website list | S |
| 26 | MAFSI rep firm members | Rep firms by MAFSI region (01 New England and so on), with addresses | **Seen**: Novi AMS HTML partial `/members/directory-customer-list` (directoryID 692); 19 public pages; "More results may be available to logged in members" | allowed for this path. robots blocks /api and /novi-api only | High. Only public rep-by-territory source | M |
| 27 | FEDA member directory and Rep Finder | Distributors (dealers) | Rep Finder redirects to RestrictedPage; directory page shows nothing logged out | needs login | Medium | L (login) |
| 28 | CFSP (NAFEM certification) | Certified individuals | No public directory found on cfsp.org or nafem.org | n/a | Low | skip |
| 29 | True serial number lookup | Model, build date, warranty from serial | **Seen** form: `GET /serial-number-search-results?serialnumber=` (HTML) | allowed (as #5) | High. Turns a nameplate photo into a model | S |
| 30 | Middleby Advantage Check Warranty | Warranty status by serial | `POST /check-warranty/search` with `sn`, CSRF and reCAPTCHA | forbidden in practice (CAPTCHA) | Medium | skip |
| 31 | Middleby Advantage manuals | Manufacturer, then model, then document list | **Seen**: `GET /api/manufacturers` JSON, then model and doc selects | unclear (Parts Town platform) | Medium. Manuals by model | M |
| 32 | Welbilt warranty registration (welbilt.my.site.com/CPS) | Registration | Salesforce form | forbidden (Welbilt terms) and a write action | Low | skip |
| 33 | MyHobartService (myhobartservice.com) | Service requests and invoices | Login only | user login only | Medium for Hobart customers | L |
| 34 | Hoshizaki warranty and tech support | Warranty lookup | Not probed; email routes listed | unknown | Medium | M |

## Top 8 to build first

1. **CFESA directory** (#1). One clean JSON endpoint and 575 geocoded service companies. Robots and content signals allow AI input. Label "CFESA member", not "certified".
2. **Hobart** (#2). One page load gives 856 locations. The ZIP endpoint returns the nearest location id. Label "Listed by Hobart"; split `tp` codes into service, parts and dealer.
3. **Alto-Shaam** (#3). One POST gives service agents, dealers and reps.
4. **Hoshizaki** (#4). Embedded array, same pattern as Jackson. Respect the 10 s crawl delay on the parent site.
5. **True service locator** (#5). WP Store Locator JSON. Pull by state centroids or per user ZIP at query time.
6. **Bullseye adapter** (#6). Build one generic Bullseye client keyed by interface name (PitcoServiceLocator first), then add each Middleby brand that uses Bullseye.
7. **True serial lookup** (#29). The first model and serial tool. Run it per user request, never in bulk.
8. **MAFSI rep firms** (#26). The only public source of reps by territory. Use the HTML partial.

Held back: **Welbilt KitchenCare** (#7) has the richest data (12 brands with authorization detail) but Welbilt's terms forbid any robot. Ask Welbilt for written permission. Roopairs already has OEM ties. If they say yes, it is an S. **Parts Town, AllPoints and WebstaurantStore** forbid automation. For parts, use a partner route (Agora, punchout, or a signed data deal), not a connector. Manitowoc Ice is next once its search call is captured.

## Exact requests for the top 3

### 1. CFESA: Directorist REST (Direct)

- `GET https://cfesa.com/wp-json/directorist/v1/listings?per_page=1` (paging: `page=N`; the plain WordPress route `/wp-json/wp/v2/at_biz_dir` returned header `X-WP-Total: 575`).
- No auth, no cookies. Returns a JSON array.
- Fields seen: `id, name, slug, permalink, date_created, date_modified, description, short_description, zip, phone, phone_2, fax, email, website, social_links, address, latitude, longitude, directory, status, featured, popular, categories[], tags[], locations[], images[]`.
- Sample: `Pappas Parts and Service Inc`, `86029 Sinatra St, Yulee, FL 32097, USA`, lat `30.618081`, lng `-81.5915829`, phone `904-649-5702`, website set.
- Notes: `categories` was empty on the sample. Service categories may need the detail page (`permalink`). Per my earlier CFESA work, take details only from the listing's Company Information section. Every page footer repeats CFESA's own HQ address.

### 2. Hobart: embedded list plus ZIP lookup (Seen)

- `GET https://www.hobartcorp.com/locations?s=342` (HTML). The `<script type="application/json" data-drupal-selector="drupal-settings-json">` blob (about 580 KB) holds `hobart_contact_us.location_data`, an array of 856 rows.
- Row fields: `id, itemid, title, header, tp, tp2, type, typeLocation, address` (HTML with `<br />`), `city, state, country, lat, lon, phone` (HTML), `phonen, phoneNumber, email, email2, websiteURL, websiteTEXT, alias` (profile path, for example `/office-bay-area-ca`).
- Type counts: `PD/341` 675 dealers, `PARTS/342` 89, `SL/342` 52, `CO/340` 34, `FR/560` 4, plus 2 odd rows. Titles show "Hobart Service <city>" (company-owned), "Authorized Hobart Service Partner <city>" and "Field Service Location".
- ZIP search seen from the page: `GET https://www.hobartcorp.com/api/locations/zipsearch?zip=94122&format=json` returns `{"count":1,"lat":"37.7612","lon":"-122.476","results":[1815]}`. 1815 is "Hobart Service Bay Area", Pleasanton CA, `tp: PARTS`.
- Adapter: parse the settings JSON like Jackson's markers. Keep the "Hobart Service" (owned) vs "Authorized Hobart Service Partner" wording as published.

### 3. Alto-Shaam: RsdListing (Seen)

- From `https://www.alto-shaam.com/dist/scripts/page/rsd-listing.js`: `$.ajax({method:"POST", url:"/"+cultureCode+"/RsdListing/GetData", dataType:"json"})`, with no body.
- `POST https://www.alto-shaam.com/en-US/RsdListing/GetData`. I sent `X-Requested-With: XMLHttpRequest` (one call without it returned HTML). Response is a JSON array of 578.
- Fields: `name, street, city, phone, phone2, email, email2, email3, email4, website, lat, long, rsdType` (`ServiceAgent` 337, `Dealer` 198, `Rep` 43). The string `"null"` stands for empty. There are no state or ZIP fields, so reverse-geocode from lat/long or parse `city`.
- Sample: `1-2-3 Equipment Solutions`, `11930 Centre Street`, `Chester`, `(888) 655-3678`, `ServiceAgent`.

### Also observed (for the next builds)

- **True**: `GET https://www.truemfg.com/wp-admin/admin-ajax.php?action=store_search&lat=37.7597&lng=-122.4750&max_results=25&search_radius=25&distance_unit=mi`. Returns rows with `id, store, address, address2, city, state, zip, country, lat, lng, phone, fax, email, url, distance, terms` ("Ice Preferred" and so on). 3 rows for 94122 at 25 mi.
- **Hoshizaki**: `accountData` objects: `name, long, lat, address` (one string), `servicetypeLabel, territory, email, phone, preferredRep`.
- **Bullseye (Pitco)**: `DoSearch2` returns `TotalResults` (11 for 94122 at 50 mi) and `ResultList[]` with `Id, Name, Address1-4, City, State, PostCode, CountryCode, Latitude, Longitude, PhoneNumber, EmailAddress, URL, CategoryNames, BusinessHours, DailyHoursList, Distance, TerritoryNames`. ClientId and ApiKey come from the page's interface config. Read them at runtime and never commit them.
- **Welbilt (blocked by terms)**: body `{"namespace":"","classname":"@udd/01pPm000008qiBd","method":"searchServicersByCoordinates","params":{"brandSegments":"ClevelandAllProducts,...","latitude":37.7597,"longitude":-122.475,"countryCode":"US","radius":100,"useKM":false,"includeService":true,"includeInstallation":true}}`. Returns `returnValue[]` with `companyName, website, distance, locations[]{locationName, city, state, postalCode, phone, email, latitude, longitude, authorizations[]{brandSegment, service, installation}}`. 11 companies and 45 locations for 94122 at 100 mi.

## Build notes

- Reuse `locator-import.ts` and `politeFetch` (robots first, honor Crawl-delay). Full-list sources (CFESA, Hobart, Alto-Shaam, Hoshizaki) go into the FES Directory import, refreshed weekly, and FES AI reads them through the MCP. Per-ZIP endpoints (True, Bullseye) can also run live at chat time.
- Missing terms (Hobart, Hoshizaki, Pitco, CFESA) are not permission. Re-check before launch.
