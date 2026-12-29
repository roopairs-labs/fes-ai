/* An app can have AI access turned off by its own admins. It then refuses what
   FES AI asks with a code its entry in FES_CONNECTED_APPS names. No imports, so
   the web app reads a reply's steps with the same functions. */

export type AiOffRule = {
  codes: string[];
  /** Where the app puts the code, when that isn't one of CODE_KEYS. */
  field?: string;
};

/** The code such a failure is saved with, on the reply's step. */
export const AI_OFF = "AI_OFF";

export const aiOffSentence = (app: string) =>
  `AI is turned off in ${app}. Ask an admin there to turn it on.`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function parseAiOffRule(value: unknown): AiOffRule | null {
  if (!isRecord(value)) return null;
  const { codes, field } = value;
  if (!Array.isArray(codes) || codes.length === 0 || !codes.every(isWord)) return null;
  if (field === undefined) return { codes };
  return isWord(field) ? { codes, field } : null;
}

const isWord = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/** Where apps put an error's code. */
const CODE_KEYS = ["code", "error_code", "errorCode", "error"];
/** The result, its error, the error's data, and one level to spare. */
const MAX_DEPTH = 4;

/** Whether a refusal carries one of the rule's codes, as a whole value. Lists
 *  are skipped: they hold results for single items, not the answer itself. */
export function hasAiOffCode(rule: AiOffRule, refusal: unknown, depth = 0): boolean {
  const body = typeof refusal === "string" ? parseObject(refusal) : refusal;
  if (!isRecord(body) || depth > MAX_DEPTH) return false;
  return (
    (rule.field ? [rule.field] : CODE_KEYS).some((key) => {
      const code = body[key];
      return (typeof code === "string" || typeof code === "number") && rule.codes.includes(String(code));
    }) || Object.values(body).some((value) => hasAiOffCode(rule, value, depth + 1))
  );
}

export function parseObject(text: string): unknown {
  if (!text.trimStart().startsWith("{")) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

type Step = { kind: string; server?: string; ok?: boolean; error?: string };

/** Whether this step of a reply ended because AI is turned off in the app. */
export function isAiOffStep({ kind, ok, error }: Step): boolean {
  if (kind !== "mcp" || ok !== false || !error) return false;
  const failure = parseObject(error);
  return isRecord(failure) && isRecord(failure.error) && failure.error.code === AI_OFF;
}

/** The apps that a reply couldn't use for that reason, each once. */
export function appsWithAiOff(steps: readonly Step[] = []): string[] {
  return [...new Set(steps.flatMap((step) => (step.server && isAiOffStep(step) ? [step.server] : [])))];
}
