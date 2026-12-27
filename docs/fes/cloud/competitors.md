# Competitors: managed repair networks and facilities software

**Status: partial. Work stopped on Dec 26, 2026 (Pacific), before the research was finished.** A usage limit cut off ten reader agents before any of them saved a file. Everything here comes from pages and search results the lead saw. Nobody has reviewed it, and the pick at the end is a working idea, not a tested one.

How to read the evidence:

- **Read** means the lead opened the page and saw the words.
- **Search only** means the lead saw it in a search result. Open the page before you rely on it.
- A company's numbers about itself are its own claims.

## What FES AI does today

Checked in the code at `e0aac3d`.

- A person can record a service request from a Service Company card. Nothing is sent to the company (`packages/backend/convex/serviceRequests/tables.ts`, `apps/v2/components/requests/request-copy.ts`).
- The only next step toward the company is a call link (`CallCompany` in `apps/v2/components/requests/request-service-form.tsx`). The request screens have no way to copy, share or email the details.
- A request holds equipment, brand, model, problem, urgency, site, ZIP and contact. It has no serial number, photo or spending limit (`serviceRequestInputFields` in `packages/backend/convex/serviceRequests/validators.ts`).
- Only the restaurant's team can change the status. The Service Company can't accept, decline or give an arrival time.
- Coverage was unknown for every company on Dec 22, 2026 (`docs/fes/research/fes-data-tools.md`).

## What the pages say

### Read

| Company | What the page says | Source | Read on |
|---|---|---|---|
| 86 Repairs | Parts Town, a parts distributor, bought it on June 30, 2026 | [Press release](https://www.globenewswire.com/news-release/2026/06/30/3319927/0/en/parts-town-acquires-86-repairs-expanding-its-foodservice-technology-capabilities.html) | Dec 26, 2026 |
| 86 Repairs | Now named My Service360. Its report covers more than 360,000 managed repairs. It says average third-party repair cost fell 1.7% from 2024 to 2025 and is still 18.3% above 2019 | [Parts Town report page](https://www.partstown.com/cm/resource-center/studies-reports-whitepapers/srw1/state-of-restaurant-equipment-repairs) | Dec 26, 2026 |
| ResQ | ResQ Plus is a monthly membership per facility, priced by a sales call. It lists a monthly repair credit, an equipment register with warranty and repair history, published rates, a free second visit if the repair fails, and a 120-day labor warranty | [ResQ Plus](https://www.getresq.com/plans/resq-plus) | Dec 26, 2026 |
| Prefix | Raised $7.5M in April 2026. Sells to multi-site restaurants and retailers. Calls itself a coordination layer that plugs into existing systems and "leverages agentic AI to automate tasks" | [Press release](https://www.businesswire.com/news/home/20260414014200/en/Prefix-Secures-%247.5M-to-Scale-its-Facility-Management-Solution-Bringing-3x-Efficiency-Gains-to-Retail-and-Restaurant-Operators) | Dec 26, 2026 |
| Ecotrak | Free up to 10 locations. Claims more than 15,000 vendors. Both lines sit beside a "Talk to sales" prompt | [Pricing](https://www.ecotrak.com/pricing) | Dec 26, 2026 |
| CorrigoPro (JLL) | Service Companies pay to use it. The unlimited plan rose from $50 to $99 a month on April 1, 2026. The other plan is $5 a month plus $5 per work order | [Price notice](https://support.jllt.com/s/article/CorrigoPro---2026-Monthly-Unlimited-Subscription-Price-Change-US-CAN) | Dec 26, 2026 |
| ServiceChannel | Invites its top Service Companies to be preferred providers. It scores them on speed, quality, engagement and price | [Provider page](https://servicechannel.com/tools/growth-opportunities-for-providers/) | Dec 26, 2026 |
| ServiceChannel | Calls ServiceChannel AI "the AI Operating System for Facilities Management". The release says it starts with AI assistance and will expand into agentic automation later | [Press release](https://servicechannel.com/press/servicechannel-launches-servicechannel-ai-for-facilities-management/) | Dec 26, 2026 |
| Fexa | On April 2, 2026 launched "The First Multi-Agent AI Platform Built for Facilities Management". Claims a 71% improvement in first-time fix rates. The lead did not see a method for that number | [Press release](https://www.prnewswire.com/news-releases/fexa-launches-fexaai-the-first-multi-agent-ai-platform-built-for-facilities-management-302728818.html) | Dec 26, 2026 |
| FacilitatorIQ | "Meet Felix, your AI facility manager" | [Home page](https://facilitatoriq.com/) | Dec 26, 2026 |
| National Restaurant Association | 7 in 10 US restaurants are single-unit operations | [National statistics](https://restaurant.org/research-and-media/research/industry-statistics/national-statistics/) | Dec 26, 2026 |

### Search only

Each result was seen on Dec 26, 2026.

- ServiceChannel charges Service Companies 1.5% of approved invoices, capped at $4 ([help page](https://servicechannel.atlassian.net/wiki/x/9wHvIg)), and 5% on preferred provider jobs ([provider page](https://servicechannel.com/tools/growth-opportunities-for-providers/)).
- Autodesk completed its purchase of MaintainX on August 3, 2026 ([8-K](https://investors.autodesk.com/static-files/038b8f81-a0b3-4473-bf9e-ffc2abe22b9c)). The agreed price was $3.6 billion ([Reuters](https://www.reuters.com/legal/transactional/autodesk-acquire-maintainx-36-billion-2026-05-28/)).
- MaintainX has a free Basic plan ([pricing](https://www.getmaintainx.com/pricing)).
- Ecotrak launched Claude and ChatGPT connections in July 2026 ([news](https://www.ecotrak.com/resources/news/ecotrak-launches-ai-powered-facility-management-suite-with-claude-connector-and-chatgpt-integration)). Its roadmap listed AI troubleshooting before a work order as still in development in May 2026 ([roadmap](https://www.ecotrak.com/resources/blog/q2-2026-ecotrak-roadmap-product-enhancements-and-what-s-next)).
- RestaurantFlow sends a contractor a work order link that needs no login ([features](https://restaurantflow.app/features)). This is the closest match to the pick below.
- Vixxo describes voice AI that calls Service Companies for arrival times ([post](https://www.vixxo.com/facilities-management-news/the-missing-eta-why-critical-repairs-stall-after-dispatch)).
- Sentinel takes repair reports by code scan, call, text or video ([page](https://www.asksentinel.ai/who-we-serve/multi-site-retail-and-restaurants)).
- Lessen claims more than 34,000 credentialed providers ([page](https://www.lessen.com/how-lessen-works)).
- The US had 412,498 independent restaurants at the end of 2025, by Technomic's count ([Restaurant Business](https://www.restaurantbusinessonline.com/operations/number-independent-restaurants-declined-23-2025)).

## Early view: copy and avoid

This uses only the pages marked Read.

**Copy**

- ResQ's plain promises: published rates, a free second visit and a labor warranty.
- ResQ's equipment register, with warranty and repair history for each unit.
- Ecotrak's free entry for small operators.

**Avoid**

- Charging the Service Company to take part, as CorrigoPro does. **Assumption:** a fee keeps some good Service Companies away. No evidence was collected for this yet.
- Claiming to be the "first agentic FM". Fexa and ServiceChannel already use close wording. Nobody was found claiming "first" for restaurant equipment, but that search was not finished.

## Not done

- No competitor was traced from "something broke" to "fixed, paid and on record".
- No reviews from restaurants or Service Companies were read.
- UpKeep, Limble, FMX, FM Dashboard, NEST, Hobart Service, Smart Care, Tech24 and the lead marketplaces were not read.
- The rules on contractor licences, AI calls and commercial email were not checked.
- No quote was checked a second time against its live page.

## How to resume

1. The Captain's artifacts hold the reader brief, the claim checker and both raw search scans under `handoffs/FESA-8/`.
2. Rerun the readers for these slices: 86 Repairs and Parts Town, Prefix and ResQ, ServiceChannel, Ecotrak and Fexa, Corrigo and the outsourced networks, self-serve maintenance software, the equipment service side, AI entrants, user opinion, lead marketplaces and rules.
3. Open every "Search only" page, then check each quote against its live page.
4. Get a second review, settle the pick, and open a PR into `fes/cloud-integration`.

## Pick (working idea, not tested)

**Let the restaurant send its recorded request to the Service Company as a link that needs no account, and never charge the Service Company to open or answer it.**

- **Why.** Our request stops at a phone number today, so the restaurant has to read the details out loud. A link would carry the equipment, the problem and the contact, and let the company answer with yes, no or a time. The restaurant would send it from its own phone or email, which fits the contact rule in `docs/fes/BRIEF.md`.
- **What cuts against it.** RestaurantFlow appears to do this already, and Ecotrak is free up to 10 locations.
- **What would flip it.** Service Companies that ignore links and only take phone calls. Nothing collected so far answers that.
