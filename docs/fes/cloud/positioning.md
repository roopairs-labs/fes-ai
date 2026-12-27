# Positioning: AI FM for restaurant equipment (E38)

Written Dec 27, 2026 (UTC). Research and copy options only. No app or site copy was changed.

Labels used below:

- **True today**: seen in the code on `fes/cloud-integration` at e0aac3d. The live app was not tested.
- **Instructed, not graded**: the assistant's prompt tells it to do this. Nobody has measured how often it does.
- **Not built**: the code says it can't, or there is no code for it.
- **Undecided**: waits on a decision outside this file.
- **Assumption**: my judgement, with no source behind it.

## Short version

1. **Drop "first".** At least four companies already claim a version of it, and one uses the exact term "agentic FM". Narrowing it to restaurants doesn't help: two companies already sell agentic AI for restaurant repairs.
2. **Hold "agentic".** FES AI can't contact, book or follow up with a Service Company yet. That is the work people would expect the word to cover.
3. **Keep "AI FM" as a short label, not as the headline.** Another company already greets visitors with "your AI facility manager".
4. **Lead with the person who has no facility manager.** Most restaurants are in that position, and the big facilities software companies aim at large chains.

## What FES AI can honestly say today

| Claim | Status | Where |
|---|---|---|
| Gives a few safe checks, most likely cause first | Instructed, not graded | `packages/backend/convex/prompts.ts` |
| Says stop and call a technician for gas, refrigerant or electrical work | Instructed, not graded | `packages/backend/convex/prompts.ts` |
| Finds Service Companies by ZIP and shows distance | True today, with thin data: 94 Service Companies published on Dec 22, 2026, plus 7 manufacturer locators and 1 association directory | `docs/fes/research/fes-data-tools.md`, `packages/backend/convex/fes/locatorConfig.ts` |
| Shows who lists a company, and says when coverage or hours aren't confirmed | True today | `docs/fes/components.md` |
| Keeps service requests where the whole team can see them | True today. It records the request and never sends it | `packages/backend/convex/serviceRequests/requests.ts` |
| Lets a team request, approve and track purchases | True today. A person checks out on the store's site | `apps/v2/components/orders/checkout-notice.tsx` |
| Takes actions in connected apps after you approve each one | True today for agents a user sets up. The four built-in agents are read-only | `packages/backend/convex/agentKit/spec.ts`, `agentKit/starters.ts` |
| Contacts, books or dispatches a Service Company | Not built | `packages/backend/convex/prompts.ts` |
| Follows up on its own until a repair is closed | Not built. Chat is the only trigger that runs | `packages/backend/convex/agentKit/spec.ts` |
| Free | Undecided. The app is invite-only, the shared model key allows 30 turns a day by default, and pricing is item E37 | `packages/backend/convex/freeTier/policy.ts` |

**Avoid "near you" as a promise.** With 94 Service Companies published nationwide, some ZIP codes will come back empty. "By ZIP" is accurate everywhere.

## What others already say

I opened each page on Dec 27, 2026.

| Company | Their words | Why it matters |
|---|---|---|
| Accessly | "Also called agentic FM. Allie is the first facilities management agent built for it." ([page](https://accessly.com.au/agentic-facilities-management)) | Same term, same claim |
| Fexa | "The First Multi-Agent AI Platform Built for Facilities Management", Apr 2, 2026 ([release](https://www.prnewswire.com/news-releases/fexa-launches-fexaai-the-first-multi-agent-ai-platform-built-for-facilities-management-302728818.html)) | Names restaurant operators as a target |
| iFaziG | "The world's first Agentic AI CAFM Operating System." ([page](https://sso.ifazig.ai/neuralops/product)) | Another "first" in the category |
| Noda | "the first agentic AI built for commercial building operations" ([post](https://www.noda.ai/insights/agentic-ai-commercial-building-operations-launch)) | Another "first" next door |
| Meal Dynamics | "the agentic AI platform" for multi-unit restaurant operators that "schedules repairs" ([homepage](https://mealdynamics.com/)) | Agentic, restaurants and repairs together |
| Prefix | "leverages agentic AI to automate tasks" for retail and restaurant repairs, Apr 14, 2026 ([release](https://www.businesswire.com/news/home/20260414014200/en/Prefix-Secures-%247.5M-to-Scale-its-Facility-Management-Solution-Bringing-3x-Efficiency-Gains-to-Retail-and-Restaurant-Operators)) | Same pairing |
| FacilitatorIQ | "Meet Felix, your AI facility manager" ([homepage](https://facilitatoriq.com/)) | Nearly our signed-out line. Free for facility teams ([page](https://facilitatoriq.com/facility-teams)) |
| ServiceChannel | "the AI operating system for facilities management", "at enterprise scale" ([release](https://servicechannel.com/press/servicechannel-launches-servicechannel-ai-for-facilities-management/)) | Aims at large multi-site teams |
| Just Holler | "Broken refrigeration equipment?" then "Connect directly with vetted technicians" ([homepage](https://justholler.com/)) | Owns the "something broke" opening |
| Concoct | "No facilities manager on staff? Our coordinators run your maintenance program" ([page](https://concoct.ca/products/managed)) | Same audience, served by people |
| Off My Plate | "your outsourced, on-site facilities manager" for San Francisco restaurants ([homepage](https://offmyplate.com/)) | Same audience, served by people |

**On "agentic".** Fexa defines it as AI that ["acts on your behalf"](https://fexa.io/blog/agentic-ai-vs-chatbots-facilities-management/) instead of waiting for a person to act on its advice. Accessly's test is ["Does it do the work, or describe it?"](https://accessly.com.au/agentic-facilities-management) By either test, FES AI's repair flow is still advice.

**On "first".** The FTC expects advertisers to have [a reasonable basis for a claim before it is published](https://www.ftc.gov/legal-library/browse/ftc-policy-statement-regarding-advertising-substantiation). With the pages above on record, "first" would be hard to support. I found nobody claiming "first" for restaurant equipment by name, but Meal Dynamics and Prefix already describe agentic repair products for restaurants, so the narrower claim is weak too. The competitors review (E36) reached the same conclusion separately.

**On "AI facility manager".** A July 2026 FTC policy statement cites its order against DoNotPay over [claims that a chatbot could replace a human lawyer](https://www.federalregister.gov/documents/full_text/html/2026/07/07/2026-13628.html). Facilities work is not law, but the shape of the claim is similar. Say what FES AI helps with. Don't say it replaces a facility manager. This is a caution, not legal advice.

## Who it is for

- 7 in 10 US restaurants are single-unit, and 9 in 10 have fewer than 50 employees ([National Restaurant Association](https://restaurant.org/research-and-media/research/industry-statistics/national-statistics/), read Dec 27, 2026).
- The US had 412,498 independent restaurants at the end of 2025 ([Nation's Restaurant News, citing Technomic](https://www.nrn.com/independent-restaurants/the-independent-restaurant-sector-shrunk-by-2-3-in-2025), read Dec 27, 2026).
- Food services and drinking places employed about 1,100 facilities managers in 2025 ([Bureau of Labor Statistics](https://data.bls.gov/projections/nationalMatrix?ioType=i&queryParams=722000), read Dec 27, 2026). That is about one for every 375 independent restaurants, before counting any chains. The figure goes by job title and employer, so it misses owners who do the work under another title and staff at separate corporate offices.
- In a trade column, a former maintenance technician says of restaurant repairs that "everything runs through one person. Usually, the person reading this." ([QSR Magazine](https://www.qsrmagazine.com/story/the-most-expensive-part-of-your-restaurants-repair-process-is-you/), read Dec 27, 2026). He now runs a repair-matching company, so treat it as an informed opinion.
- 42.4% of operators say they are cautious about AI and 26.2% say they are excited. Complexity is their top AI concern ([National Restaurant Association survey of 212 operators](https://restaurant.org/research-and-media/media/press-releases/new-research-from-the-national-restaurant-association-identifies-connected-technology-as-restaurants/), read Dec 27, 2026). That favors leading with the job, not the technology.

**The repo disagrees with itself about the audience.** The assistant's prompt says it works for restaurant owners and operators. `docs/fes/servicechannel-connector.md` says users are mostly Service Companies, and a comment in `apps/v2/components/team/team-parts.tsx` says workspaces are per Service Company. This file picks restaurants for the landing page. If the first customers are really Service Companies, the pick needs another look.

## Rules for any version

- No other company's brand name in the product name, headlines, starters or examples.
- No "first", "only", "verified" or "authorized".
- No promise to send, book, dispatch or guarantee anyone.
- "Service Companies", always capitalized. No em dashes.
- Say "Private beta" while access is by invitation.
- Spell out "facility manager" the first time. Don't expect a visitor to know "FM".

## Direction 1: You are the facility manager

**For:** owners and general managers with no facilities team.

**Headline:** When equipment breaks, the facility manager is you.

**Subhead:** FES AI helps you decide what to check, who to call and what to write down. Restaurant equipment only.

**Proof points**

1. Safe checks first, and a clear stop for gas, refrigerant and electrical work. (Instructed, not graded)
2. Service Companies by ZIP, with distance and who lists them. (True today)
3. One shared record of every service request your team saves. (True today)

**Landing page draft**

> Private beta
>
> **When equipment breaks, the facility manager is you.**
>
> FES AI helps you decide what to check, who to call and what to write down. Restaurant equipment only.
>
> [Request beta access] [Sign in]
>
> **Know what to check.** Describe the problem in your own words. Get a few safe checks, starting with the most likely cause. If it involves gas, refrigerant or electrical work, FES AI tells you to stop and call a technician.
>
> **Know who to call.** Add your ZIP to see Service Companies, how far away they are and who lists them. If coverage or hours aren't confirmed, it says so.
>
> **Know what happened last time.** Save each service request with the equipment, the problem and its status, so the next manager on shift doesn't start from zero.
>
> **You stay in charge.** FES AI doesn't contact Service Companies, book visits or place orders on its own. You make the call.
>
> Running a restaurant without a facilities team? Tell us about your kitchen. [Request beta access]

**Strength:** it names a real situation in plain words and explains "AI FM" without the jargon.
**Risk:** people-run services already speak to this audience, so the page has to show quickly that this is software you ask.

## Direction 2: Equipment down

**For:** whoever is standing in front of the broken machine.

**Headline:** Equipment down? Start with the safe checks.

**Subhead:** Tell FES AI what broke and your ZIP. Get a few checks to try, then Service Companies to call.

**Proof points**

1. A short list of checks, most likely cause first. (Instructed, not graded)
2. Emergency rules that put getting people out ahead of any troubleshooting. (Instructed, not graded)
3. Service Companies by ZIP, with a call button when a phone number is on file. (True today)

**Landing page draft**

> Private beta
>
> **Equipment down? Start with the safe checks.**
>
> Tell FES AI what broke and your ZIP. Get a few checks to try, then Service Companies to call.
>
> [Request beta access] [Sign in]
>
> **1. Say what's wrong.** "Walk-in is warm." "Ice machine stopped." Plain words are enough.
>
> **2. Try the safe checks.** Power, settings, door gaskets, filters, drains. Nothing that needs a technician.
>
> **3. Make the call.** See Service Companies by ZIP and call from the list.
>
> **Smell gas?** Leave the building first, then call 911 or the gas utility from outside.

**Strength:** the fastest to understand, and it matches what people type when something fails.
**Risk:** it sounds like repair marketplaces that can send a technician. FES AI can't. An invite-only product also can't help someone whose cooler is down tonight.

## Direction 3: Straight answers

**For:** people who have been burned by bad listings or a confident chatbot.

**Headline:** If we can't confirm it, we say so.

**Subhead:** FES AI finds Service Companies, brands, reps and parts for restaurant equipment, and shows where its listings come from.

**Proof points**

1. Listings say who stands behind them: the manufacturer or the company itself. (True today)
2. "Coverage not confirmed" and "Hours not confirmed" appear when the data is missing. (True today)
3. Nothing happens without you. A person checks out every order, and actions in connected apps wait for approval. (True today)

**Landing page draft**

> Private beta
>
> **If we can't confirm it, we say so.**
>
> FES AI finds Service Companies, brands, reps and parts for restaurant equipment, and shows where its listings come from.
>
> [Request beta access] [Sign in]
>
> **See who says so.** "Listed by" means the manufacturer lists them. "Company says" means the company does. You can tell the difference before you call.
>
> **See what's missing.** No published hours? No confirmed coverage? You'll know before you drive across town.
>
> **Nothing behind your back.** FES AI doesn't place orders. If you connect other apps, each action there waits for your OK.

**Strength:** none of the pages I opened lead with this, and the product already does it.
**Risk:** it answers a doubt people have later. It doesn't say why to visit in the first place. Today it would also draw attention to thin data, because no company has confirmed coverage yet.

## Direction 4: The agentic FM (hold)

**For:** operators with several locations, once FES AI can finish a service task.

**Headline:** The agentic FM for restaurant equipment.

**Subhead:** Tell it what broke. It lines up the next step, waits for your OK and follows up until the job is closed.

**Proof points**

1. Every action waits for your approval. (True today for connected apps)
2. Sends the request to the Service Company you choose. (Not built)
3. Follows up and keeps the record current. (Not built)

**Landing page draft**

> **The agentic FM for restaurant equipment.**
>
> Tell it what broke. It lines up the next step, waits for your OK and follows up until the job is closed.
>
> **It prepares the job.** Equipment, problem and location in one request.
>
> **You approve it.** Nothing goes out until you say yes.
>
> **It follows through.** It tracks the reply, updates the record and tells you when something stalls.

**Don't publish this until all four are true:**

1. An approved request reaches a real Service Company.
2. FES AI tracks the reply and follows up without a new chat message.
3. The team can see a log of what it did and who approved it.
4. A graded test shows how often it finishes the job correctly.

Leave "first" out even then.

## Side by side

| | True today | Closest rival message | Says why to visit | Keeps the AI FM idea |
|---|---|---|---|---|
| 1. You are the facility manager | Yes, with checks not yet graded | People-run services | Yes | Yes, in plain words |
| 2. Equipment down | Yes, with checks not yet graded | Repair marketplaces | Yes, most directly | Weakly |
| 3. Straight answers | Yes | None found in the pages opened | Not by itself | No |
| 4. The agentic FM | No | Several, some claiming "first" | Yes | Yes |

## Where the pick would land in the app

These are proposals for whoever owns the copy. Nothing here has been applied.

| Surface | Today | Proposed |
|---|---|---|
| Signed-out page, `apps/v2/components/team/access-gate.tsx` | "Your AI facility manager for restaurant equipment: troubleshoot problems and find Service Companies near you." | The Direction 1 headline and subhead |
| Page title, `apps/v2/lib/seo.ts` | "FES AI · Your AI FM for restaurant equipment" | "FES AI · Help when restaurant equipment breaks" |
| Meta description, `apps/v2/lib/seo.ts` | "Request beta access to FES AI, your AI facility manager for restaurant equipment. Find Service Companies, compare parts and track team purchases." | "For restaurants without a facility manager: safe checks, Service Companies by ZIP and a shared repair record when equipment breaks. Private beta." |
| Home headline, `apps/v2/lib/fes-starters.ts` | "Your AI FM for restaurant equipment." | Keep. People here have already signed in |
| Home subline, `apps/v2/lib/fes-starters.ts` | "Troubleshooting, Service Companies and parts. Free." | "Troubleshooting, Service Companies and parts." until pricing is decided |

**Starters without brand names.** Four of today's six name a manufacturer. Proposed set:

1. My walk-in cooler is warm, what should I check?
2. Who repairs commercial dishwashers near 94538?
3. Ice machine stopped making ice, what now?
4. How do I file a warranty claim on a reach-in cooler?
5. Where can I get a thermostat for my fryer?
6. Who services combi ovens in Houston?

`apps/v2/lib/fes-starters.test.ts` requires "AI FM for restaurant equipment" in the page title, so the title change needs that test updated on purpose. The starters and the other lines fit its current checks.

The pages under `apps/v2/app/about` still carry the pitch of the chat app this repo was cloned from, such as "Meet the AI chat app that actually cares". Replace or hide them before anyone is sent there.

## Name risks

- **fes.ai belongs to another company.** Finding Engineered Solutions goes by "FES" and sells a digital product expert, starting with fasteners ([homepage](https://fes.ai/), read Dec 27, 2026).
- **FE&S is our industry's trade magazine,** Foodservice Equipment & Supplies ([about page](https://fesmag.com/about-fes), read Dec 27, 2026).

I did not do a trademark search. Have one done before any public launch. This file doesn't propose a rename.

## Assumptions, and how to test them

| Assumption | Cheap test, once David is ready to contact people |
|---|---|
| Many owners don't know "FM" means facility manager | Show five owners the current headline and ask what the product does |
| "Agentic" means little to this audience | Same five people, same question, Direction 4 headline |
| Direction 1 earns more access requests than today's line | Run each for the same length of time and compare completed requests |
| Restaurants, not Service Companies, are the first customers | Read the role and company fields on the access requests already received |

No one outside the team was contacted for this file.

## The pick

**Direction 1: "When equipment breaks, the facility manager is you."**

It keeps the AI FM idea and says it in words an owner already uses. It speaks to restaurants with no facility manager, while the largest AI facilities products I found aim at big multi-site teams. Everything on the page matches what the code does today, though the quality of the safe checks still needs grading.

Use Direction 3's line, "If we can't confirm it, we say so," as the supporting promise. Keep "AI FM" as the short label inside the app. Leave "first" out for good, and bring back "agentic" when the four conditions in Direction 4 are met.
