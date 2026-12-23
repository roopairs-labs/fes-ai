# Fixture provenance

Captured 2026-12-22 by `scripts/capture-fixtures.ts`: one polite request per fixture with the FES AI User-Agent, after robots.txt. Contact emails are blanked, and anything key-like is removed or replaced with `REDACTED-RUNTIME-KEY`. Tests read these files only. They never call the network.

| Fixture | Request | Rows | Trimmed |
|---|---|---|---|
| `cfesa-listings-page1.json` | `GET https://cfesa.com/wp-json/directorist/v1/listings?per_page=100&page=1` | 100 of 575 | `_links`, `images`, emails |
| `hobart-locations.html` | `GET https://www.hobartcorp.com/locations?s=342` | 856 | Only `hobart_contact_us` from drupal-settings-json is kept; emails |
| `hobart-zipsearch.json` | `GET https://www.hobartcorp.com/api/locations/zipsearch?zip=94122&format=json` | 1 id | none |
| `alto-shaam-getdata.json` | `POST https://www.alto-shaam.com/en-US/RsdListing/GetData` (XHR header) | 578 | emails |
| `hoshizaki-locator.html` | `GET https://halocatorprod.powerappsportals.com/ServiceRepLocator/` | 1,241 | Only the `accountData` script is kept (the page also carries a Maps key); emails |
| `true-store-search.json` | `GET https://www.truemfg.com/wp-admin/admin-ajax.php?action=store_search&lat=37.7597&lng=-122.475&max_results=25&search_radius=25&distance_unit=mi` | 3 | emails |
| `bullseye-pitco-config.json` | `GET https://wswrapper.bullseyelocations.com/InterfaceConfiguration/GetInterfaceConfiguration?interfaceName=PitcoServiceLocator` | config | Only the four fields the client reads; key replaced |
| `bullseye-pitco-search.json` | `GET https://ws.bullseyelocations.com/RestSearch.svc/DoSearch2?countryId=1&radius=50&latitude=37.7593&longitude=-122.4836&postalCode=94122&CategoryLimiterIDs=104503&InterfaceID=27327&pageSize=100&startIndex=0&ClientId=7511&ApiKey=…` | 11 | Hours, category tree, attributes, emails |
| `zippopotam-94122.json` | `GET https://api.zippopotam.us/us/94122` | 1 | none |

The True fixture was captured with the research probe's parameters (25 mi, 25 results). The connector now asks for the caller's radius and up to 50 results. The fixture server routes by path, so the test still exercises the parser on the real response.
