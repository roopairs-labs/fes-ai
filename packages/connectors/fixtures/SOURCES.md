# Fixture provenance

Captured 2026-12-22 (Southbend, Rational, Ice-O-Matic and Jackson on 2026-12-23) by `scripts/capture-fixtures.ts`: one polite request per fixture with the FES AI User-Agent, after robots.txt. Contact emails (and any email-like value, since some sources type emails into phone or website fields) are blanked, and anything key-like is removed or replaced with `REDACTED-RUNTIME-KEY`. Tests read these files only. They never call the network.

| Fixture | Request | Rows | Trimmed |
|---|---|---|---|
| `cfesa-listings-page1.json` | `GET https://cfesa.com/wp-json/directorist/v1/listings?per_page=100&page=1` | 100 of 575 | `_links`, `images`, emails |
| `alto-shaam-getdata.json` | `POST https://www.alto-shaam.com/en-US/RsdListing/GetData` (XHR header) | 578 | emails |
| `true-store-search.json` | `GET https://www.truemfg.com/wp-admin/admin-ajax.php?action=store_search&lat=37.7597&lng=-122.475&max_results=25&search_radius=25&distance_unit=mi` | 3 | emails |
| `bullseye-pitco-config.json` | `GET https://wswrapper.bullseyelocations.com/InterfaceConfiguration/GetInterfaceConfiguration?interfaceName=PitcoServiceLocator` | config | Only the four fields the client reads; key replaced |
| `bullseye-pitco-search.json` | `GET https://ws.bullseyelocations.com/RestSearch.svc/DoSearch2?countryId=1&radius=50&latitude=37.7593&longitude=-122.4836&postalCode=94122&CategoryLimiterIDs=104503&InterfaceID=27327&pageSize=100&startIndex=0&ClientId=7511&ApiKey=…` | 11 | Hours, category tree, attributes, emails |
| `bullseye-southbend-config.json` | `GET https://wswrapper.bullseyelocations.com/InterfaceConfiguration/GetInterfaceConfiguration?interfaceName=SouthbendCrownServiceAgents` | config | Only the four fields the client reads; key replaced |
| `bullseye-southbend-search.json` | `GET https://ws.bullseyelocations.com/RestSearch.svc/DoSearch2?...&CategoryLimiterIDs=109648,109666&InterfaceID=25984&ClientId=7654&ApiKey=…` | 3 | Hours, category tree, attributes, emails |
| `rational-servicepartners-us.json` | `GET https://www.rational-online.com/en_us/system/servicepartnerjson.json` | 242 of 1,553 | US rows only; emails |
| `ice-o-matic-stores.js` | `GET https://cdn.storelocatorwidgets.com/json/<Ice-O-Matic widget account>` | 663 | Only `stores` (the response also carries map API keys); emails |
| `jackson-find-an-agent.html` | `GET https://www.jacksonwws.com/find-an-agent/` | 227 markers | Only the `markers[]` script and the fields the parser reads (no contact names or emails) |
| `zippopotam-94122.json` | `GET https://api.zippopotam.us/us/94122` | 1 | none |

The True fixture was captured with the research probe's parameters (25 mi, 25 results). The connector now asks for the caller's radius and up to 50 results. The fixture server routes by path, so the test still exercises the parser on the real response.
