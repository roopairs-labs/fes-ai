/* What the grader can find wrong with what the app gives the model. All of
   it is checked without a model, on every test run. */

export const RULES = {
  not_offered: "The tool the model sees doesn't offer the value a right answer needs.",
  request_refused: "The directory refuses the request the app sends.",
  detail_lost: "A detail the user gave never reaches the directory.",
  fact_hidden: "The lookup finds the fact, but the text the model reads leaves it out.",
  results_forgotten: "The next turn no longer knows which companies were on the cards.",
  no_rule: "Nothing in the model's instructions names this as something not to guess.",
  not_nearest_first: "The cards are not nearest first.",
  far_away: "Most cards for a search near a ZIP are over 100 miles away or have no distance.",
  wrong_first: "The best company is not the first card.",
} as const;

export type Rule = keyof typeof RULES;
export type Finding = { rule: Rule; detail: string };
