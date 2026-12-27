/* The home face's copy: FES AI as an AI FM (facility manager) for restaurant
   equipment. The headline names the job, the subline lists what it does.
   Static on purpose: it describes the product, so it doesn't need a model
   to write it. */
export const HOME_HEADLINE = "Your AI FM for restaurant equipment.";
export const HOME_SUBLINE = "Troubleshooting, Service Companies and parts. Free.";

/* The home screen's starters, one per job an operator brings: finding a
   Service Company (by ZIP and by brand), troubleshooting, warranty and
   parts. */
export const FES_STARTERS = [
  "My walk-in cooler is warm, what should I check?",
  "Who repairs Hobart dishwashers near 94538?",
  "Ice machine stopped making ice, what now?",
  "How do I file a warranty claim on a True cooler?",
  "Where can I get a Vulcan fryer thermostat?",
  "Who services Rational ovens in Houston?",
] as const;

/** Whether a message is one of the starters, sent as it stands. */
export function isStarter(text: string): boolean {
  return FES_STARTERS.some((starter) => starter === text);
}
