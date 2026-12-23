/** A skill every user gets: bundled in code, listed on every chat turn. */
export type BuiltinSkill = {
  name: string;
  /** What the model sees in the skills list: when to load it. */
  description: string;
  instructions: string;
};
