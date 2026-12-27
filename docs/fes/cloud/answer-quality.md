# Where FES AI's answers are weak

On December 26, 2026, we wrote 317 questions a restaurant operator could ask and ran the lookups each one needs through the app's own tools. **66 of them hit a weak spot in the app.** Those can go wrong with any model, because the app loses something before the model writes a word.

No model has answered these questions yet. This report covers what the app gives the model, not what the model says.

The questions are in [packages/backend/tests/answer-quality/questions](../../../packages/backend/tests/answer-quality/questions), split by topic. The backend tests run all of them offline.

## Weak spots

For the current list, with every question, run the report (see [How to use it](#how-to-use-it)). On December 26 it showed:

| Weak spot | Questions | Example | Where the fix goes |
|---|---|---|---|
| A brand search with a city but no ZIP fails | 4 | "Who services Rational ovens in Houston?" | `convex/fes/tools.ts` |
| The next message forgets the companies on the cards | 10 | "Compare the first two" | `convex/inference/attachments.ts` |
| Some emergencies have no rule | 3 | "GREASE FIRE IN THE FRYER" | `convex/prompts.ts` |
| The model can't read facts the directory sent | 12 | "Is United Service Technologies open Saturdays?" | `convex/fes/summary.ts` |
| Most of the companies shown are far away | 11 | "hobart repair 94539" | `convex/fes/tools.ts` |
| Dealer searches use a category the directory refuses | 3 | "Restaurant supply store near 94539" | `convex/fes/tools.ts` |
| Nothing tells the model not to guess | 24 | "Rational is showing Service 25, what is it?" | `convex/prompts.ts` |

One question counts twice, so the column adds up to 67.

**City but no ZIP.** `find_by_brand` lets the model pass a city, but the directory's brand search only takes a ZIP. It refuses the request, and the user sees an error. The Houston question is one of the six starters on our own home screen.

**Forgotten companies.** Only the words of a reply carry over to the next message. The cards don't. If the reply named two companies and the user asks about the third, the model doesn't know who that was. Even for the ones it named, it has lost the id it needs to open or compare them.

**Emergencies.** The rules cover gas, electrical and refrigerant. They don't cover a grease fire, someone who is hurt, or a carbon monoxide alarm. "Never put water on hot oil" is only in the fryer playbook, which the model may not open.

**Facts the model can't read.** The directory sends these, but the text we pass to the model leaves them out: branch addresses, hours, website, home city, what the company does, CFESA membership in search results, and how many companies service a brand.

**Far away.** For Hobart service near 94539, 10 companies show up. Two are within 100 miles (10.7 and 84.1). Four are 216 to 427 miles away, and four have no distance on file. The nearest one is first, so the order is right. All 11 questions come down to this one search, so it is one problem, not 11.

**Dealers.** We tell the model the category is `dealers-distributors`. The directory calls it `dealers-and-distributors`.

**Guessing.** The instructions say never to guess hours, coverage, prices, warranty terms or part numbers. They don't mention error codes (14 questions), specs such as size and voltage (5), or that the directory only covers the United States (5).

## What the data can't answer yet

For 110 questions, FES AI doesn't hold the full answer. A good reply says so and points to the next best place, such as the manufacturer's page.

| What people ask for | Questions | Example | What is missing |
|---|---|---|---|
| Part numbers, prices and stock | 14 | "What's the part number for the thermostat on a Vulcan LG300 fryer?" | A parts catalog |
| Error codes and specs | 19 | "Frymaster fryer says E05 and won't heat" | A manuals library |
| Who works on a kind of equipment | 16 | "Who fixes commercial ice machines near 94539?" | The directory lists brands, not equipment types |
| Warranty terms | 12 | "How long is the Hoshizaki warranty?" | Terms by brand and model |
| Whether a company covers a place | 9 | "Does United Service Technologies cover 94539?" | Confirmed service areas. None is published, so the answer is always "not confirmed". |
| Checks for equipment with no playbook | 8 | "20 quart mixer won't turn on" | Playbooks for mixers, hoods, disposers, microwaves, toasters, soft serve and coffee |
| Hours | 7 | "Who does 24/7 emergency service near 94539?" | Hours are on file for 28 of 214 locations |
| What a repair costs | 7 | "What's Bay Master's trip charge?" | Rates and prices |
| Places outside the US | 5 | "Who fixes Rational ovens in Toronto?" | Companies outside the US |
| Ratings | 4 | "Best rated repair company near 94539?" | Reviews |
| Some manufacturers' own lists | 4 | "Does Hobart have its own service list for 94122?" | Hobart, Vulcan and Hoshizaki don't allow it. Manitowoc's terms are unclear, so it isn't connected. |
| Licenses and insurance | 3 | "Is Bay Master licensed and insured?" | Credentials other than CFESA membership |
| Who owns a brand | 2 | "Who owns Hobart?" | Parent companies. The directory gives Hobart as its own owner, but ITW owns it. |

The location counts are from [the December 22 data review](../research/fes-data-tools.md).

## How to use it

Run these from `packages/backend`:

```sh
bun test tests/answer-quality                 # the test that CI runs
bun tests/answer-quality/report.ts            # every weak spot, with its question
bun tests/answer-quality/report.ts --save     # also updates known-weak.json
```

- **A new weak spot fails the test.** `known-weak.json` lists the ones we already know. If your change adds one, fix the change. Use `--save` only when the new result is right.
- **A search nobody has recorded can't be checked.** If your change sends one, the finding says `no saved answer in docs/fes/mcp-transcripts for …`. Record the answer the way [the transcripts README](../mcp-transcripts/README.md) shows. Don't use `--save` for it.
- **Fixing one doesn't fail the test.** It prints what you fixed. Run `--save` to take it off the list, so it can't come back unnoticed.
- **To add a question,** put it in the file for its topic under `questions/`. `questions.ts` explains each field. Only `id`, `ask`, `type` and `reply` are required.

## What this doesn't tell you

- **How a real model does.** Each question also says what a good reply looks like: who comes first, what it must say, and what it must never say. For the 14 questions where a mistake does the most harm, `replyPhrases.test.ts` tries those rules on right and wrong sample replies. Nothing grades a real reply yet.
- **Whether every search finds the right companies.** The directory's saved answers are mostly for Hobart, ZIP 94539 and one company. The saved manufacturer lists are for ZIP 94122. 61 questions are checked all the way to the results and 16 partly. For another 83, the test only knows that the directory would accept the search. The other 157 don't search for a company.
- **What users ask most.** We wrote the questions from what the app is for. None come from real chats.
