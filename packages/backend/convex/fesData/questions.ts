import { definition } from "./check";

/* A question has to lead somewhere: an input of the tool takes the reply, or at
   least one option already has an answer to give. The contract's schemas hold
   only part of this. */

type Question = {
  certainty: "depends_on";
  askFor: string;
  options: { answer: { certainty: string; reasonCode?: string } }[];
};

const isQuestion = (node: object): node is Question => "certainty" in node && node.certainty === "depends_on";

const answers = ({ answer }: Question["options"][number]): boolean =>
  answer.certainty === "confirmed" || answer.reasonCode === "sources_disagree";

/** Null when every question in `output` leads somewhere. */
export function deadEnd(tool: string, output: unknown): string | null {
  const inputs = (definition(`${tool}_input`).properties ?? {}) as Record<string, unknown>;
  const stuck = (node: unknown): boolean => {
    if (!node || typeof node !== "object") return false;
    if (isQuestion(node)) return !(node.askFor in inputs) && !node.options.some(answers);
    return Object.values(node).some(stuck);
  };
  return stuck(output) ? "question: nothing can settle it" : null;
}
