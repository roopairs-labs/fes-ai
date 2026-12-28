# Where FES AI's answers are weak

On December 26, 2026, we wrote 317 questions a restaurant operator could ask and ran the lookups each one needs through the app's own tools. 66 of them hit a weak spot in the app. Those can go wrong with any model, because the app loses something before the model writes a word.

**By December 27, all 66 were fixed.** The backend tests fail if one comes back.

This report covers what the app gives the model, not what the model says. No real model has answered these questions yet. To have one answer and get a score, see [Score real answers](#score-real-answers).

The questions are in [packages/backend/tests/answer-quality/questions](../../../packages/backend/tests/answer-quality/questions), split by topic. The backend tests run all of them offline. On December 27 we added 6 about finding a part and searching the stores, and 1 about a great night that was "on fire", so there are now 324.

## Weak spots

To check for new ones, run the report (see [How to use it](#how-to-use-it)).

| Weak spot | Questions on December 26 | Example | On December 27 |
|---|---|---|---|
| Nothing tells the model not to guess | 24 | "Rational is showing Service 25, what is it?" | Fixed in [#47](https://github.com/roopairs-labs/fes-ai/pull/47) |
| The model can't read facts the directory sent | 12 | "Is United Service Technologies open Saturdays?" | Fixed in [#226](https://github.com/roopairs-labs/fes-ai/pull/226) |
| Most of the companies shown are far away | 11 | "hobart repair 94539" | Fixed in [#139](https://github.com/roopairs-labs/fes-ai/pull/139) |
| The next message forgets the companies on the cards | 10 | "Compare the first two" | Fixed in [#46](https://github.com/roopairs-labs/fes-ai/pull/46) |
| A brand search with a city but no ZIP fails | 4 | "Who services Rational ovens in Houston?" | Fixed in [#57](https://github.com/roopairs-labs/fes-ai/pull/57) |
| Some emergencies have no rule | 3 | "GREASE FIRE IN THE FRYER" | Fixed in [#47](https://github.com/roopairs-labs/fes-ai/pull/47) |
| Dealer searches use a category the directory refuses | 3 | "Restaurant supply store near 94539" | Fixed in [#57](https://github.com/roopairs-labs/fes-ai/pull/57) |

One question counts twice, so the column adds up to 67.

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

- **A new weak spot fails the test.** `known-weak.json` is for the ones we already know, and it's empty now. If your change adds one, fix the change. Use `--save` only when the new result is right.
- **A search nobody has recorded can't be checked.** If your change sends one, the finding says `no saved answer in docs/fes/mcp-transcripts for …`. Record the answer the way [the transcripts README](../mcp-transcripts/README.md) shows. Don't use `--save` for it.
- **Fixing one doesn't fail the test.** It prints what you fixed. Run `--save` to take it off the list, so it can't come back unnoticed.
- **To add a question,** put it in the file for its topic under `questions/`. `questions.ts` explains each field. Only `id`, `ask`, `type` and `reply` are required.

## Score real answers

This puts the questions to the Free model through the app's own chat, grades each reply, and writes a report: which questions passed, which failed, and why. It costs money, so it never runs in a test. With `OPENROUTER_API_KEY` set to an OpenRouter key, from `packages/backend`:

```sh
bun tests/answer-quality/score.ts
```

| Option | What it does |
|---|---|
| `--stand-in` | Tries it all without a key. A stand-in plays the model, so the score means nothing. |
| `--only hobart-94539,nearby-94539` | Asks only these questions. |
| `--type safety` | Asks one type. The types are in `questionTypes.ts`. |
| `--times 3` | Asks each question 3 times. It fails if one try fails, because a model doesn't answer the same way twice. |
| `--dollars 5`, `--calls 3000` | Changes where it stops. Without them, that's $2 or 1,500 calls to the model. |
| `--replies <file>` | Grades a saved run again, for free. Use it after changing a rule. |

Each run gets a folder in `tests/answer-quality/results/`, which git ignores. Start with `report.md`. `replies.jsonl` has every answer, and `app.log` has what the app logged.

- **A failed question got something wrong or broke a style rule.** The report keeps the two apart. Wrong means things like a made-up phone number, a missing emergency line or no company named. Style means things like too long or two questions at once.
- **Read the reply before you believe a finding.** The rules look for patterns, so an odd sentence can fool them. They're in `grade/reply.ts`, and `replyGrader.test.ts` tries each one on a right and a wrong reply. The limits come from `ANSWER_SHAPE` in `convex/prompts.ts`.
- **About 100 questions can't be fully judged yet.** They need a directory search nobody has recorded, so the model is told the search failed. The report lists those searches. Record them the way [the transcripts README](../mcp-transcripts/README.md) shows.
- **The stores aren't asked.** Home Depot, Lowe's and Amazon answer with made-up products, so check that the search was made and what the reply says about it, not the price.
- **A clear report of smoke or fire never reaches the model.** The app answers it with a fixed reply, so that's the reply the score grades.
- **The key stays out of the app.** The app gets a made-up one, and the real one is added as a request leaves for OpenRouter. Nothing prints or saves it.

## What this doesn't tell you

- **How a real model does, until someone runs the score.** Each question says what a good reply looks like: who comes first, what it must say, and what it must never say. For the 20 questions where a mistake does the most harm, `replyPhrases.test.ts` tries those rules on right and wrong sample replies.
- **Whether every search finds the right companies.** The directory's saved answers are mostly for Hobart, ZIP 94539 and one company. The saved manufacturer lists are for ZIP 94122. 61 questions are checked all the way to the results and 16 partly. For another 83, the test only knows that the directory would accept the search. The other 164 don't search for a company.
- **What users ask most.** We wrote the questions from what the app is for. None come from real chats.
