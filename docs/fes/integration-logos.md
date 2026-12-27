# Integration logos

The apps in `packages/backend/convex/integrationRegistry/entries.ts` show logos we bundle, from `apps/v2/public/logos`. Apps from Composio's wider catalog and listings from the admin console bring their own pictures.

## Adding one

1. Take the logo from the vendor's own brand page or website, or from an openly licensed set. Use the symbol, not the name spelled out: it is drawn as small as 24 px. SVG is best, otherwise a PNG about 256 px wide.
2. Save it in `apps/v2/public/logos` and name it in the app's entry: `logo: { file: "acme.svg" }`. It sits on a white tile in light and dark mode. If the mark doesn't show up on white, set `tile` to the vendor's own background color.
3. Add it to the table below.

`apps/v2/lib/integration-logos.test.ts` fails for an app without a logo, a logo no app uses, a logo missing from the table, and an SVG with a script or an outside link in it.

## Where each one came from

Checked December 27, 2026.

| File | Source | What we changed |
|---|---|---|
| `gmail.svg` | Google: <https://www.gstatic.com/images/branding/productlogos/gmail_2026/v2/web/192px.svg> | Nothing |
| `googlecalendar.svg` | Google: <https://www.gstatic.com/images/branding/productlogos/calendar_2026/v2/web/192px.svg> | Nothing |
| `googlesheets.svg` | Google: <https://www.gstatic.com/images/branding/productlogos/sheets_2026q3/v1/web/192px.svg> | Nothing |
| `googledrive.svg` | Google: <https://www.gstatic.com/images/branding/productlogos/drive_2026/v2/web/192px.svg> | Nothing |
| `outlook.svg` | Microsoft's icon library: <https://res.cdn.office.net/files/fabric-cdn-prod_20261110.001/assets/brand-icons/product/svg/outlook_48x1.svg> | Trimmed the empty margin |
| `slack.svg` | gilbarbara/logos (CC0): <https://github.com/gilbarbara/logos/blob/main/logos/slack-icon.svg> | Nothing |
| `quickbooks.svg` | Simple Icons 16.42.0 (CC0): <https://simpleicons.org/?q=quickbooks> | Filled in with `#2CA01C`, the color Simple Icons lists |
| `hubspot.svg` | Simple Icons 16.42.0 (CC0): <https://simpleicons.org/?q=hubspot> | Filled in with `#FF4800`, from hubspot.com's icon |
| `salesforce.svg` | gilbarbara/logos (CC0): <https://github.com/gilbarbara/logos/blob/main/logos/salesforce.svg> | Shortened the numbers, 18 KB to 3 KB |
| `notion.svg` | gilbarbara/logos (CC0): <https://github.com/gilbarbara/logos/blob/main/logos/notion-icon.svg> | Nothing |
| `airtable.svg` | gilbarbara/logos (CC0): <https://github.com/gilbarbara/logos/blob/main/logos/airtable.svg> | Colors from airtable.com's icon |
| `twilio.svg` | gilbarbara/logos (CC0): <https://github.com/gilbarbara/logos/blob/main/logos/twilio-icon.svg> | Nothing |
| `maintainx.png` | The home screen icon of <https://www.getmaintainx.com/> | Nothing |
| `fmx.svg` | The logo of <https://www.gofmx.com/>: `/wp-content/themes/fmx/assets/images/logos/fmx-logo-blue-bright.svg` | Nothing |
| `limble.svg` | The symbol <https://limble.com/> names as its logo | Nothing. The tile color is from its home screen icon |
| `ecotrak.png` | <https://www.ecotrak.com/icon.png> | Nothing |
| `servicechannel.svg` | <https://servicechannel.com/dist/images/temp/svg/logo.svg> | Kept the symbol, without the name |
| `corrigo.png` | The icon of <https://www.corrigopro.com/>: `/wp-content/uploads/2017/09/cropped-corrigo-bug-192x192.png` | Nothing |
| `servicem8.png` | The home screen icon of <https://www.servicem8.com/> | Nothing |
| `roopairs.svg` | The icon of the Roopairs app, <https://app.roopairs.com/> | Nothing |
| `square.svg` | Simple Icons 16.42.0 (CC0): <https://simpleicons.org/?q=square> | Filled in with black |
| `upkeep.svg` | The logo of <https://upkeep.com/> | Kept the symbol, without the name |
| `toast.svg` | Toast's brand book for partners, page 4: <https://d2c9w5yn32a2ju.cloudfront.net/Toast-Brand-Book-Partners.pdf> | Nothing |

## What the vendors allow

An open license covers the drawing. The logo is still the vendor's trademark, so these rules apply whichever copy we use.

| Vendor | Its rule |
|---|---|
| Google | You may show product icons in "a grid of products that are compatible with your services" ([product co-branding](https://about.google/brand-resource-center/guidance/apis/)). Google Drive's logo needs no approval ([Drive branding](https://developers.google.com/workspace/drive/api/guides/branding)). |
| Microsoft | Icons from its library may be used "to illustrate that Application integrates with one or more Microsoft products", with the product's name next to them ([icon license](https://aka.ms/fluentui-assets-license)). |
| Intuit | You may use a logo only "to visually depict your application's ability to interoperate" with QuickBooks, at 16 px or more ([marketing](https://developer.intuit.com/app/developer/qbo/docs/go-live/publish-app/marketing-requirements), [logos](https://developer.intuit.com/app/developer/qbo/docs/go-live/list-on-the-app-store/naming-and-logo-guidelines)). |
| Notion | You may use its marks to describe how your product relates to Notion ([trademark guidelines](https://notion.notion.site/Notion-Trademark-Usage-Guidelines-9826313c686a4f6e9d8a48347162714b)). |
| Salesforce | Partners may show its logo in a list of products they integrate with ([partner branding](https://www.salesforce.com/en-us/wp-content/uploads/sites/4/documents/legal/Agreements/alliance-agreements-and-terms/Partner_Branding_Guidelines_SFDC.pdf)). Other developers may use it in a diagram of how the products work together ([trademark guidelines](https://www.salesforce.com/company/legal/tmcusageguidelines/)). |
| Toast | Partners may use the icon alone where space is tight, in Toast's colors (the brand book above). |
| Slack | Most uses need a written license ([brand terms](https://slack.com/terms-of-service/slack-brand)). |
| Twilio | The logo needs written permission ([trademark guidelines](https://www.twilio.com/en-us/legal/trademark)). |
| HubSpot | The sprocket needs approval through a form. Partner badges are preferred ([branding guidelines](https://www.hubspot.com/partners/technology/branding-guidelines)). |
| Square | Its public terms cover showing that Square processes your payments ([trademark terms](https://squareup.com/us/en/legal/general/square-developers-trademark-terms)). They don't mention integrations. |
| ServiceM8 | You may use the logos in its media kit "in accordance with our branding guidelines" ([press page](https://www.servicem8.com/press-media)). We couldn't find those guidelines. |
| Roopairs | The same team makes Roopairs and FES AI. |
| Airtable, MaintainX, FMX, Limble, Ecotrak, ServiceChannel, Corrigo, UpKeep | We found no public rule. |

Nobody has asked Slack, Twilio or HubSpot for permission. The page showed their logos before we bundled them, from Composio.
