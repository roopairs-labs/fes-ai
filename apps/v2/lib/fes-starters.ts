/* The home screen's starters: the questions FES AI is built to answer,
   one per kind of search (repair by ZIP, who services a brand, compare,
   find an agent, parts, coverage). Static on purpose: they describe the
   product, so they don't need a model to write them. */
export const FES_STARTERS = [
  "Hobart slicer repair near 94538",
  "Who services Rational ovens in Houston?",
  "Compare service companies in San Diego",
  "Find a Jackson dishwasher service agent",
  "Where can I get a Vulcan fryer thermostat?",
  "Who covers ice machine repair in 30303?",
] as const;
